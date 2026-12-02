const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveFile, inspectFilePath } = require("./file-utils");

const CHUNK_SIZE = 1024 * 1024;

function createCheckpoint({ signal, checkpoint } = {}) {
    return () => {
        checkpoint?.();
        signal?.throwIfAborted();
    };
}

function getIdentity(stat) {
    if (!stat.isFile()) {
        throw new Error("Target is not a regular file.");
    }

    return Object.freeze({
        dev: String(stat.dev),
        ino: String(stat.ino),
        size: String(stat.size),
        mtime: String(stat.mtimeNs),
        ctime: String(stat.ctimeNs),
        birthtime: String(stat.birthtimeNs)
    });
}

function sameIdentity(first, second) {
    return Object.keys(first).every(key => first[key] === second[key]);
}

function assertSameIdentity(expected, actual) {
    if (!sameIdentity(expected, actual)) {
        throw new Error("File changed or was replaced. Register the file again.");
    }
}

function assertPathMatchesHandle(pathIdentity, handleIdentity) {
    // Windows path-based stat may report dev=0 even though handle-based
    // stat reports the actual volume identifier. Only permit that specific
    // difference when comparing a named path with its opened handle.
    const normalizedPath = process.platform === "win32" && pathIdentity.dev === "0"
        ? { ...pathIdentity, dev: handleIdentity.dev }
        : pathIdentity;

    assertSameIdentity(normalizedPath, handleIdentity);
}

function inspectIdentity(file) {
    if (!inspectFilePath(file)) {
        throw new Error(`File not found: ${file}`);
    }

    return getIdentity(fs.lstatSync(file, { bigint: true }));
}

async function snapshotFile(file, check, expectedIdentity = null) {
    check();

    const initialIdentity = inspectIdentity(file);

    if (expectedIdentity) {
        assertSameIdentity(expectedIdentity.path, initialIdentity);
    }

    const size = Number(initialIdentity.size);

    if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error("File size exceeds the supported range.");
    }

    const hash = createHash("sha256");
    const handle = await fs.promises.open(file, "r");

    let openedIdentity;

    try {
        check();

        openedIdentity = getIdentity(await handle.stat({ bigint: true }));

        assertPathMatchesHandle(initialIdentity, openedIdentity);
        assertSameIdentity(initialIdentity, inspectIdentity(file));

        if (expectedIdentity) {
            assertSameIdentity(expectedIdentity.handle, openedIdentity);
        }

        const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(1, size)));

        let remaining = size;

        while (remaining > 0) {
            check();

            const length = Math.min(buffer.length, remaining);
            const { bytesRead } = await handle.read(buffer, 0, length, null);

            check();

            if (bytesRead === 0) {
                throw new Error("File changed while being read. Register the file again.");
            }

            hash.update(buffer.subarray(0, bytesRead));
            remaining -= bytesRead;
        }

        check();

        assertSameIdentity(openedIdentity, getIdentity(await handle.stat({ bigint: true })));
        assertSameIdentity(initialIdentity, inspectIdentity(file));

        check();
    } finally {
        await handle.close();
    }

    check();

    // Recheck the named path after releasing the open file handle.
    assertSameIdentity(initialIdentity, inspectIdentity(file));

    check();

    return {
        size,
        sha256: hash.digest("hex"),
        identity: Object.freeze({
            path: initialIdentity,
            handle: openedIdentity
        })
    };
}

async function captureFileReference(filePath, { cwd, signal, checkpoint } = {}) {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
        throw new Error("File registration requires an absolute execution root.");
    }

    const root = path.resolve(cwd);
    const file = resolveFile(filePath, root);
    const check = createCheckpoint({ signal, checkpoint });

    const snapshot = await snapshotFile(file, check);

    return Object.freeze({
        root,
        path: file,
        name: path.basename(file),
        ...snapshot
    });
}

// References supplied here must originate from the trusted backend registry.
// Never accept an arbitrary renderer-supplied reference or path.
async function revalidateFileReference(reference, options = {}) {
    if (!reference || typeof reference.root !== "string" || !path.isAbsolute(reference.root)
        || typeof reference.path !== "string" || !path.isAbsolute(reference.path)
        || !reference.identity || typeof reference.sha256 !== "string") {
        throw new Error("Invalid file registration.");
    }

    const file = resolveFile(reference.path, reference.root);
    const check = createCheckpoint(options);

    const current = await snapshotFile(file, check, reference.identity);

    if (current.size !== reference.size || current.sha256 !== reference.sha256) {
        throw new Error("File contents changed. Register the file again.");
    }

    return reference;
}

module.exports = {
    captureFileReference,
    revalidateFileReference
};