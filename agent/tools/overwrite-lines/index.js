const {
    resolveFile, readTextSnapshot, normalizeLineEndings, assertEditableText,
    validateExpectedHash, verifyExpectedHash, encodeText, atomicWriteFile, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args = {}, context = {}) {
    const expectedRange = args.expectedRange === true || args.expectedRange === "true";

    const call = toolCall("overwrite-lines", `path="${args.path}" start=${args.start} endExclude=${args.endExclude}${args.startsWith !== undefined ? ` startsWith="${args.startsWith}"` : ""}${expectedRange ? " expectedRange=true" : ""}${args.expectedHash !== undefined ? ` expectedHash=${args.expectedHash}` : ""}`);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        validateExpectedHash(args.expectedHash);

        if (typeof args.content !== "string") throw new Error("Replacement content must be text.");

        if (args.expectedRange !== undefined && ![true, false, "true", "false"].includes(args.expectedRange)) {
            throw new Error("expectedRange must be true or false.");
        }

        if (expectedRange && typeof args.expectedContent !== "string") {
            throw new Error("expectedRange=true requires an expected original content block.");
        }

        if (!expectedRange && args.expectedContent !== undefined) {
            throw new Error("Expected original content requires expectedRange=true.");
        }

        const start = Number(args.start);
        const end = Number(args.endExclude);

        if (!Number.isSafeInteger(start) || start < 0) {
            throw new Error("start must be a non-negative integer.");
        }

        if (!Number.isSafeInteger(end) || end < start) {
            throw new Error("endExclude must be an integer greater than or equal to start.");
        }

        const file = resolveFile(args.path, context.cwd);
        const original = readTextSnapshot(file);

        checkpoint();

        verifyExpectedHash(original, args.expectedHash);
        assertEditableText(original);

        const lines = original.lines.slice();

        if (start > lines.length || end > lines.length) {
            throw new Error(`Range [${start}, ${end}) exceeds file length (${lines.length} lines).`);
        }

        if (args.startsWith !== undefined) {
            const existing = lines[start];

            if (existing === undefined || !existing.startsWith(args.startsWith)) {
                throw new Error(`startsWith check failed at line ${start}.`);
            }
        }

        if (expectedRange) {
            const actual = lines.slice(start, end).join("\n");
            const expected = normalizeLineEndings(args.expectedContent);

            if (actual !== expected) {
                throw new Error(`Expected original range mismatch at lines [${start}, ${end}). File was not modified.`);
            }
        }

        const newLines = args.content.length ? normalizeLineEndings(args.content).split("\n") : [];

        const updatedLines = [
            ...lines.slice(0, start),
            ...newLines,
            ...lines.slice(end)
        ];

        let updated = updatedLines.join(original.eol);

        if (updatedLines.length && original.hasFinalNewline) {
            updated += original.eol;
        } else if (updated.endsWith(original.eol)) {
            throw new Error("Replacement would introduce a final newline into a file without one.");
        }

        checkpoint();

        const hash = atomicWriteFile(file, encodeText(updated, original), {
            original,
            expectedHash: args.expectedHash,
            signal: context.signal,
            checkpoint
        });

        return success(undefined, undefined, {
            prefix: `${call}${end - start} lines replaced with ${newLines.length} lines\r\nSHA-256: ${hash}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[overwrite-lines error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };