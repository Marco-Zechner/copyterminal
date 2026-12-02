const {
    resolveFile, readTextSnapshot, assertEditableText,
    verifyExpectedHash, encodeText, atomicWriteFile, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");
const { parseLineReplacement, prepareLineReplacement } = require("./text-operations");

function run(args = {}, context = {}) {
    const expectedRange = args.expectedRange === true || args.expectedRange === "true";

    const call = toolCall("overwrite-lines", `path="${args.path}" start=${args.start} endExclude=${args.endExclude}${args.startsWith !== undefined ? ` startsWith="${args.startsWith}"` : ""}${expectedRange ? " expectedRange=true" : ""}${args.expectedHash !== undefined ? ` expectedHash=${args.expectedHash}` : ""}`);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        const { start, end } = parseLineReplacement(args);

        const file = resolveFile(args.path, context.cwd);
        const original = readTextSnapshot(file);

        checkpoint();

        verifyExpectedHash(original, args.expectedHash);
        assertEditableText(original);

        const { newLines, updatedLines } = prepareLineReplacement(original, args, start, end, expectedRange);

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