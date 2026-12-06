const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

const MAX_READ_BYTES = 64 * 1024 * 1024;

class ExtensionFileError extends Error {
    constructor(code, message, file = null) {
        super(message);
        this.code = code;
        this.file = file;
    }
}

function validateFilename(filename) {
    if (typeof filename !== "string" || !filename.length || filename === "." || filename === ".."
        || /[/\\:\0]/.test(filename) || /[. ]$/.test(filename)) {
        throw new Error("Expected a single portable filename.");
    }
}

function validateDirectory(directory) {
    if (typeof directory !== "string" || directory.includes("\0") || !path.isAbsolute(directory)) {
        throw new Error("Expected an absolute extension directory.");
    }
}

async function verifyDirectory(directory) {
    validateDirectory(directory);

    const info = await fs.lstat(directory);

    if (!info.isDirectory() || info.isSymbolicLink()) {
        throw new ExtensionFileError("DIRECTORY_CHANGED", "Extension directory is no longer an ordinary directory.");
    }

    const resolved = await fs.realpath(directory);

    if (path.relative(directory, resolved) !== "") {
        throw new ExtensionFileError("DIRECTORY_REDIRECTED", "Extension directory resolves through an unexpected alias.");
    }
}

async function inspectRegularFile(directory, filename, { allowEmpty = false } = {}) {
    validateDirectory(directory);
    validateFilename(filename);

    const location = path.join(directory, filename);

    let info;

    try {
        info = await fs.lstat(location, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new ExtensionFileError("MISSING_FILE", `Required extension file is missing: ${filename}`, filename);
        }

        throw new ExtensionFileError("FILE_UNAVAILABLE", `Unable to inspect ${filename}: ${error.message}`, filename);
    }

    if (!info.isFile() || info.isSymbolicLink()) {
        throw new ExtensionFileError("INVALID_FILE_TYPE", `Expected a regular file: ${filename}`, filename);
    }

    if (!allowEmpty && info.size === 0n) {
        throw new ExtensionFileError("EMPTY_FILE", `Required extension file is empty: ${filename}`, filename);
    }

    return { location, info };
}

function sameFileState(a, b) {
    return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
        && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
        && a.birthtimeNs === b.birthtimeNs;
}

function samePathAndHandle(pathInfo, handleInfo) {
    // Windows path-based stat can report dev=0 while handle-based
    // stat reports the actual volume identifier.
    const normalized = process.platform === "win32" && pathInfo.dev === 0n
        ? { ...pathInfo, dev: handleInfo.dev }
        : pathInfo;

    return sameFileState(normalized, handleInfo);
}

function changed(filename, detail) {
    return new ExtensionFileError("FILE_CHANGED", `Extension file changed ${detail}: ${filename}`, filename);
}

async function assertPathUnchanged(location, initial, filename) {
    let current;

    try {
        current = await fs.lstat(location, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT") throw changed(filename, "during reading");
        throw error;
    }

    if (!current.isFile() || current.isSymbolicLink() || !sameFileState(initial, current)) {
        throw changed(filename, "during reading");
    }
}

async function readVerifiedFile(directory, filename, maxBytes, { allowEmpty = false } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_READ_BYTES) {
        throw new Error("Invalid verified file byte limit.");
    }

    await verifyDirectory(directory);

    const { location, info } = await inspectRegularFile(directory, filename, { allowEmpty });

    function tooLarge() {
        return new ExtensionFileError("FILE_TOO_LARGE", `Extension file exceeds its byte limit: ${filename}`, filename);
    }

    if (info.size > BigInt(maxBytes)) throw tooLarge();

    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
    const handle = await fs.open(location, flags);

    let contents;

    try {
        const opened = await handle.stat({ bigint: true });

        if (!opened.isFile() || !samePathAndHandle(info, opened)) {
            throw changed(filename, "before reading");
        }

        await assertPathUnchanged(location, info, filename);

        // Allocate only the initial file size plus one byte. The extra byte
        // detects growth without allocating the entire configured limit.
        const buffer = Buffer.alloc(Number(info.size) + 1);

        let length = 0;

        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);

            if (bytesRead === 0) break;

            length += bytesRead;
        }

        if (length > maxBytes) throw tooLarge();

        const after = await handle.stat({ bigint: true });

        if (!after.isFile() || !sameFileState(opened, after) || BigInt(length) !== opened.size) {
            throw changed(filename, "while being read");
        }

        await assertPathUnchanged(location, info, filename);

        contents = buffer.subarray(0, length);
    } finally {
        await handle.close();
    }

    await assertPathUnchanged(location, info, filename);
    await verifyDirectory(directory);

    return contents;
}

module.exports = {
    MAX_READ_BYTES,
    ExtensionFileError,
    verifyDirectory,
    inspectRegularFile,
    readVerifiedFile
};