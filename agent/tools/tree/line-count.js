const fs = require("node:fs");
const { inspectFilePath } = require("../file-utils");
const { decodeText } = require("../text-utils");
const { countLogicalLines } = require("../logical-line-count");

const MAX_TREE_LINE_FILE_BYTES = 1024 * 1024;
const MAX_TREE_LINE_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_TREE_LINE_FILES = 4096;
const READ_CHUNK_BYTES = 64 * 1024;

// Opening without following the final link and avoiding blocking on a
// replaced FIFO provides additional protection on POSIX. Windows uses
// the component inspection and descriptor identity checks below.
const OPEN_FLAGS = fs.constants.O_RDONLY | (process.platform === "win32" ? 0
    : (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));

function sameFileState(first, second, pathAndHandle = false) {
    if (!first?.isFile() || !second?.isFile()
        || first.isSymbolicLink() || second.isSymbolicLink()) return false;

    // Only named-path versus open-handle comparisons may normalize the
    // missing Windows volume identifier. Path/path and handle/handle
    // comparisons retain strict device identity.
    const sameDevice = first.dev === second.dev
        || (pathAndHandle && process.platform === "win32" && first.dev === 0n);

    return sameDevice && first.ino === second.ino
        && first.mode === second.mode && first.size === second.size
        && first.nlink === second.nlink && first.mtimeNs === second.mtimeNs
        && first.ctimeNs === second.ctimeNs && first.birthtimeNs === second.birthtimeNs;
}

// Keep cancellation checkpoints outside recoverable filesystem error
// handlers. A failed metadata read must not swallow a section deadline.
function attempt(operation) {
    try {
        return operation();
    } catch {
        return null;
    }
}

function createTreeLineCounter(checkpoint = () => {}) {
    let remainingBytes = MAX_TREE_LINE_TOTAL_BYTES;
    let remainingFiles = MAX_TREE_LINE_FILES;

    return function countFile(file, initial) {
        checkpoint();

        if (!initial?.isFile() || initial.isSymbolicLink()
            || typeof initial.size !== "bigint" || initial.size < 0n
            || initial.size > BigInt(MAX_TREE_LINE_FILE_BYTES)) return null;

        // Reserve an additional byte for the EOF/growth check, including
        // empty files. Reservations are not refunded after failed reads.
        const capacity = Number(initial.size) + 1;

        if (remainingFiles === 0 || capacity > remainingBytes) return null;

        remainingFiles--;
        remainingBytes -= capacity;

        const inspected = attempt(() => inspectFilePath(file, { bigint: true }));

        checkpoint();

        if (!sameFileState(initial, inspected)) return null;

        const fd = attempt(() => fs.openSync(file, OPEN_FLAGS));

        if (fd === null) {
            checkpoint();
            return null;
        }

        try {
            checkpoint();

            const opened = attempt(() => fs.fstatSync(fd, { bigint: true }));
            const currentPath = attempt(() => inspectFilePath(file, { bigint: true }));

            checkpoint();

            if (!sameFileState(inspected, opened, true)
                || !sameFileState(inspected, currentPath)) return null;

            // At most one bounded file buffer is retained. Unlike
            // readFileSync, growth cannot cause an unbounded allocation.
            const bytes = Buffer.allocUnsafe(capacity);
            let received = 0;

            while (received < capacity) {
                checkpoint();

                const length = Math.min(READ_CHUNK_BYTES, capacity - received);
                const amount = attempt(() => fs.readSync(fd, bytes, received, length, received));

                checkpoint();

                if (amount === null) return null;
                if (amount === 0) break;

                received += amount;
            }

            // Reject short reads, appended contents, and ordinary file
            // identity or metadata changes observed during inspection.
            if (BigInt(received) !== opened.size) return null;

            const after = attempt(() => fs.fstatSync(fd, { bigint: true }));
            const finalPath = attempt(() => inspectFilePath(file, { bigint: true }));

            checkpoint();

            if (!sameFileState(opened, after)
                || !sameFileState(inspected, finalPath)) return null;

            let decoded;

            try {
                decoded = decodeText(bytes.subarray(0, received));
            } catch {
                return null;
            }

            checkpoint();

            // Apply the same conservative control-character heuristic
            // as Review inventories, after decoding the supported BOM.
            if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(decoded.text)) {
                return null;
            }

            const result = countLogicalLines(decoded.text);

            checkpoint();

            return result;
        } finally {
            attempt(() => fs.closeSync(fd));
            checkpoint();
        }
    };
}

module.exports = {
    createTreeLineCounter,
    MAX_TREE_LINE_FILE_BYTES,
    MAX_TREE_LINE_TOTAL_BYTES,
    MAX_TREE_LINE_FILES
};