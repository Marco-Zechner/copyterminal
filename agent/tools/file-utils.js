const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const {
    sha256, validateExpectedHash, verifyExpectedHash,
    splitTextLines, normalizeLineEndings, decodeSnapshot,
    assertEditableText, encodeText, preserveTextFormat,
    describeTextSnapshot, timestamp, toolCall, ensureNewline
} = require("./text-utils");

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
function inspectFilePath(file, { bigint = false } = {}) {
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
            stat = fs.lstatSync(current, { bigint });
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

function readTextSnapshot(file) {
    return decodeSnapshot(readRawSnapshot(file));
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