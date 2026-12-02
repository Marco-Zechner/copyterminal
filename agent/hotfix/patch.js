const { success } = require("../tools/tool-result");
const { normalizeLineEndings } = require("../tools/text-utils");
const { parseBoolean } = require("../tools/replace/text-operations");

const {
    parseUnifiedDiff, applyUnifiedDiff
} = require("../tools/patch/unified-diff");

const { reconstructPatch } = require("./line-operations");

const {
    assertArguments, checkpointFor, toolFailure,
    proposedDocument, editResult, verifyDocumentHash
} = require("./tool-utils");

const ARGUMENTS = ["path", "expectedHash", "dryRun", "content"];

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ARGUMENTS);

        if (context.validCodeBlock !== true) {
            throw new Error("Missing or invalid code block. Patch was not executed.");
        }

        const dryRun = parseBoolean(args.dryRun, "dryRun");

        if (typeof args.content !== "string" || !args.content.length) {
            throw new Error("Patch content must be nonempty text.");
        }

        verifyDocumentHash(snapshot, args.expectedHash);

        const applied = applyUnifiedDiff(
            snapshot.lines, snapshot.hasFinalNewline, args.content, checkpoint
        );

        const hunks = parseUnifiedDiff(args.content, checkpoint);
        const updated = reconstructPatch(snapshot, hunks, checkpoint);

        const expected = applied.lines.join("\n") +
            (applied.lines.length && snapshot.hasFinalNewline ? "\n" : "");

        if (normalizeLineEndings(updated) !== expected) {
            throw new Error("Patch reconstruction produced inconsistent content.");
        }

        const proposal = proposedDocument(snapshot, updated, checkpoint);

        const summary = `${applied.hunkCount} hunks, ${applied.addedLines} lines added, ${applied.removedLines} lines removed.\r\n`;

        if (dryRun) {
            return {
                ...success(undefined, undefined, {
                    prefix: `Dry run: ${summary}` +
                        "No document changes.\r\n" +
                        `Current SHA-256: ${snapshot.hash}\r\n` +
                        `Proposed SHA-256: ${proposal.hash}\r\n`
                }),
                changed: false,
                dryRun: true,
                proposedHash: proposal.hash
            };
        }

        return editResult(undefined, proposal, {
            prefix: `Patch validated: ${summary}` +
                (proposal.changed ? "Proposed working-copy edit.\r\n" : "Document unchanged.\r\n") +
                `SHA-256: ${proposal.hash}\r\n`
        });
    } catch (error) {
        return toolFailure("patch", error);
    }
}

module.exports = { run };