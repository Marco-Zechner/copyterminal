const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { INVOCATION_PREFIX } = require("../protocol");

function resolveFile(filePath, cwd) {
    if (!filePath || typeof filePath !== "string") throw new Error("Missing path argument.");

    const root = path.resolve(cwd?.trim() || os.homedir());
    const target = path.resolve(root, filePath);
    const relative = path.relative(root, target);

    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error("Path is outside the selected root folder.");
    }

    return target;
}

// Check all existing path components without following symbolic links.
function inspectFilePath(file) {
    const absolute = path.resolve(file);
    const volume = path.parse(absolute).root;
    const parts = absolute.slice(volume.length).split(path.sep).filter(Boolean);

    let current = volume;

    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];

        if (process.platform === "win32" && part.includes(":")) {
            throw new Error("Alternate data streams are not supported.");
        }

        current = path.join(current, part);

        let stat;

        try {
            stat = fs.lstatSync(current);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        if (stat.isSymbolicLink()) {
            throw new Error(`Symbolic link or junction will not be followed: ${current}`);
        }

        if (i === parts.length - 1) {
            if (!stat.isFile()) throw new Error("Target is not a regular file.");
            return stat;
        }

        if (!stat.isDirectory()) {
            throw new Error(`Path component is not a directory: ${current}`);
        }
    }

    throw new Error("Target is not a regular file.");
}

function sha256(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

function validateExpectedHash(expectedHash) {
    if (expectedHash === undefined) return;

    if (typeof expectedHash !== "string" || !/^[a-fA-F0-9]{64}$/.test(expectedHash)) {
        throw new Error("expectedHash must contain exactly 64 hexadecimal characters.");
    }
}

function verifyExpectedHash(snapshot, expectedHash) {
    validateExpectedHash(expectedHash);

    if (expectedHash === undefined) return;

    if (!snapshot) {
        throw new Error("expectedHash requires an existing file.");
    }

    if (snapshot.hash !== expectedHash.toLowerCase()) {
        throw new Error(`Hash mismatch: expected ${expectedHash}, found ${snapshot.hash}. File was not modified.`);
    }
}

function readRawSnapshot(file) {
    const stat = inspectFilePath(file);

    if (!stat) throw new Error(`File not found: ${file}`);

    const bytes = fs.readFileSync(file);

    return {
        file,
        bytes,
        hash: sha256(bytes),
        mode: stat.mode
    };
}

function splitTextLines(text) {
    if (!text.length) return [];

    const lines = text.split(/\r\n|\r|\n/);

    if (/(?:\r\n|\r|\n)$/.test(text)) lines.pop();

    return lines;
}

function normalizeLineEndings(text, eol = "\n") {
    if (typeof text !== "string") throw new Error("Content must be text.");

    return text.replace(/\r\n|\r|\n/g, eol);
}

function decodeText(bytes) {
    let encoding = "utf8";
    let bom = Buffer.alloc(0);

    const prefix = bytes.subarray(0, 4).toString("hex");

    if (prefix === "fffe0000" || prefix === "0000feff") {
        throw new Error("Unsupported encoding: UTF-32.");
    }

    if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
        bom = bytes.subarray(0, 3);
    } else if (bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))) {
        encoding = "utf16le";
        bom = bytes.subarray(0, 2);
    } else if (bytes.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) {
        encoding = "utf16be";
        bom = bytes.subarray(0, 2);
    }

    const decoderName = {
        utf8: "utf-8",
        utf16le: "utf-16le",
        utf16be: "utf-16be"
    }[encoding];

    let text;

    try {
        text = new TextDecoder(decoderName, {
            fatal: true,
            ignoreBOM: true
        }).decode(bytes.subarray(bom.length));
    } catch {
        throw new Error("Unsupported or invalid text encoding.");
    }

    if (text.includes("\0")) {
        throw new Error("Binary files or text containing NUL characters are not supported.");
    }

    return { text, encoding, bom };
}

function decodeSnapshot(snapshot) {
    const decoded = decodeText(snapshot.bytes);
    const endings = decoded.text.match(/\r\n|\r|\n/g) || [];
    const distinctEndings = new Set(endings);

    return {
        ...snapshot,
        ...decoded,
        lines: splitTextLines(decoded.text),
        eol: endings[0] || "\n",
        mixedEndings: distinctEndings.size > 1,
        hasFinalNewline: /(?:\r\n|\r|\n)$/.test(decoded.text)
    };
}

function readTextSnapshot(file) {
    return decodeSnapshot(readRawSnapshot(file));
}

function assertEditableText(snapshot) {
    if (snapshot.mixedEndings) {
        throw new Error("Mixed line endings are not supported for automatic text modifications.");
    }
}

function encodeText(text, format = {}) {
    if (typeof text !== "string") throw new Error("Content must be text.");

    if (text.includes("\0")) {
        throw new Error("Text content cannot contain NUL characters.");
    }

    // Refuse unpaired UTF-16 surrogate code units instead of replacing them
    // silently with Unicode replacement characters during encoding.
    if (Buffer.from(text, "utf8").toString("utf8") !== text) {
        throw new Error("Content contains invalid Unicode characters.");
    }

    const encoding = format.encoding ?? "utf8";
    const bom = format.bom ?? Buffer.alloc(0);

    let bytes;

    switch (encoding) {
        case "utf8":
            bytes = Buffer.from(text, "utf8");
            break;
        case "utf16le":
            bytes = Buffer.from(text, "utf16le");
            break;
        case "utf16be":
            bytes = Buffer.from(text, "utf16le").swap16();
            break;
        default:
            throw new Error(`Unsupported encoding: ${encoding}`);
    }

    return Buffer.concat([bom, bytes]);
}

function preserveTextFormat(text, snapshot) {
    assertEditableText(snapshot);

    let updated = normalizeLineEndings(text, snapshot.eol);

    // An empty replacement must remain genuinely empty.
    if (!updated.length) return updated;

    if (snapshot.hasFinalNewline) {
        if (!updated.endsWith(snapshot.eol)) updated += snapshot.eol;
    } else if (updated.endsWith(snapshot.eol)) {
        updated = updated.slice(0, -snapshot.eol.length);

        if (updated.endsWith(snapshot.eol)) {
            throw new Error("Replacement would introduce trailing blank lines into a file without a final newline.");
        }
    }

    return updated;
}

function assertUnchanged(file, snapshot) {
    const current = readRawSnapshot(file);

    if (current.hash !== snapshot.hash) {
        throw new Error(`File changed during modification: expected ${snapshot.hash}, found ${current.hash}.`);
    }

    return current;
}

function atomicWriteFile(file, bytes, { original = null, expectedHash, signal, checkpoint } = {}) {
    const check = () => {
        checkpoint?.();
        signal?.throwIfAborted();
    };

    if (!Buffer.isBuffer(bytes)) throw new Error("Atomic write requires a byte buffer.");

    verifyExpectedHash(original, expectedHash);
    check();

    if (original) {
        assertUnchanged(file, original);
    } else if (inspectFilePath(file)) {
        throw new Error("File already exists. New-file overwrite protection refused the write.");
    }

    check();

    const directory = path.dirname(file);

    fs.mkdirSync(directory, { recursive: true });
    inspectFilePath(file);

    check();

    const temporary = path.join(directory, `.copyterminal-${randomUUID()}.tmp`);

    let ownsTemporary = false;
    let fd = null;

    try {
        const mode = original ? original.mode & 0o777 : 0o666;

        fd = fs.openSync(temporary, "wx", mode);
        ownsTemporary = true;

        check();

        fs.writeFileSync(fd, bytes);

        check();

        fs.fsyncSync(fd);

        fs.closeSync(fd);
        fd = null;

        if (original && process.platform !== "win32") {
            fs.chmodSync(temporary, mode);
        }

        check();

        if (original) {
            const retryDelays = [10, 25, 50, 100];

            for (let attempt = 0; ; attempt++) {
                // Revalidate the path and complete original bytes before every
                // publication attempt, including retries after Windows locking errors.
                const current = assertUnchanged(file, original);
                verifyExpectedHash(current, expectedHash);

                check();

                try {
                    fs.renameSync(temporary, file);
                    ownsTemporary = false;
                    break;
                } catch (error) {
                    const retryDelay = retryDelays[attempt];

                    if (process.platform !== "win32" || retryDelay === undefined
                        || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) {
                        throw error;
                    }

                    check();

                    // Keep the existing synchronous tool contract. Monotonic
                    // deadline checkpoints remain effective around each delay.
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelay);

                    check();
                }
            }
        } else {
            // Hard-link publication is atomic and fails if the destination
            // already exists. Unlike rename, it cannot overwrite a new file.
            inspectFilePath(file);
            check();

            fs.linkSync(temporary, file);
        }
    } finally {
        try {
            if (fd !== null) fs.closeSync(fd);
        } finally {
            if (ownsTemporary) fs.rmSync(temporary, { force: true });
        }
    }

    return sha256(bytes);
}

function readLines(file) {
    return readTextSnapshot(file).lines;
}

function describeTextSnapshot(snapshot) {
    const lineEndings = snapshot.mixedEndings
        ? "mixed"
        : !/[\r\n]/.test(snapshot.text)
            ? "none"
            : { "\n": "LF", "\r\n": "CRLF", "\r": "CR" }[snapshot.eol];

    return [
        `SHA-256: ${snapshot.hash}`,
        `File bytes: ${snapshot.bytes.length}`,
        `Total lines: ${snapshot.lines.length}`,
        `Encoding: ${snapshot.encoding}${snapshot.bom.length ? " (BOM)" : ""}`,
        `Line endings: ${lineEndings}`,
        `Final newline: ${snapshot.hasFinalNewline ? "yes" : "no"}`
    ].join("\r\n") + "\r\n";
}

function timestamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, "0");
    const ms = String(d.getMilliseconds()).padStart(3, "0");

    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}`;
}

function toolCall(name, args = "") {
    return `${timestamp()} ${INVOCATION_PREFIX}${name}${args ? ` ${args}` : ""}\r\n`;
}

function ensureNewline(value) {
    return /(?:\r\n|\r|\n)$/.test(value) ? value : value + "\r\n";
}

module.exports = {
    resolveFile,
    inspectFilePath,
    sha256,
    validateExpectedHash,
    verifyExpectedHash,
    readRawSnapshot,
    decodeSnapshot,
    readTextSnapshot,
    splitTextLines,
    normalizeLineEndings,
    assertEditableText,
    encodeText,
    preserveTextFormat,
    assertUnchanged,
    atomicWriteFile,
    readLines,
    describeTextSnapshot,
    timestamp,
    toolCall,
    ensureNewline
};