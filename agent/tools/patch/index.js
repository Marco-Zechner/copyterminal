const {
    resolveFile, readTextSnapshot, assertEditableText, assertUnchanged,
    validateExpectedHash, verifyExpectedHash, encodeText, sha256,
    atomicWriteFile, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");
const { applyUnifiedDiff } = require("./unified-diff");

function run(args = {}, context = {}) {
    const dryRun = args.dryRun === true || args.dryRun === "true";

    const call = toolCall("patch", [
        `path=${JSON.stringify(args.path)}`,
        `dryRun=${dryRun}`,
        ...(args.expectedHash !== undefined ? [`expectedHash=${args.expectedHash}`] : [])
    ].join(" "));

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        if (!context.validCodeBlock) {
            throw new Error("Missing or invalid code block. Patch was not executed.");
        }

        if (args.dryRun !== undefined && ![true, false, "true", "false"].includes(args.dryRun)) {
            throw new Error("dryRun must be true or false.");
        }

        if (typeof args.content !== "string" || !args.content.length) {
            throw new Error("Patch content must be nonempty text.");
        }

        validateExpectedHash(args.expectedHash);

        const file = resolveFile(args.path, context.cwd);
        const original = readTextSnapshot(file);

        checkpoint();

        verifyExpectedHash(original, args.expectedHash);
        assertEditableText(original);

        const applied = applyUnifiedDiff(
            original.lines, original.hasFinalNewline, args.content, checkpoint
        );

        let updated = applied.lines.join(original.eol);

        if (applied.lines.length && original.hasFinalNewline) {
            updated += original.eol;
        }

        checkpoint();

        const bytes = encodeText(updated, original);
        const proposedHash = sha256(bytes);
        const unchanged = proposedHash === original.hash;

        const summary = `${applied.hunkCount} hunks, ${applied.addedLines} lines added, ${applied.removedLines} lines removed.\r\n`;

        checkpoint();

        if (dryRun) {
            // Detect changes to the source during validation, without
            // creating temporary files or writing the proposed bytes.
            assertUnchanged(file, original);

            return success(undefined, undefined, {
                prefix: call +
                    `Dry run: ${summary}` +
                    "No file changes.\r\n" +
                    (unchanged ? "Patch would produce identical bytes.\r\n" : "") +
                    `Current SHA-256: ${original.hash}\r\n` +
                    `Proposed SHA-256: ${proposedHash}\r\n`
            });
        }

        let hash;

        if (unchanged) {
            assertUnchanged(file, original);
            hash = original.hash;
        } else {
            hash = atomicWriteFile(file, bytes, {
                original,
                expectedHash: args.expectedHash,
                signal: context.signal,
                checkpoint
            });
        }

        return success(undefined, undefined, {
            prefix: call +
                `Patch applied: ${summary}` +
                (unchanged ? "File unchanged: patch produced identical bytes.\r\n" : "") +
                `SHA-256: ${hash}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[patch error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };