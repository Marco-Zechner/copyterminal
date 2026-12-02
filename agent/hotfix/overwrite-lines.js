const {
    parseLineReplacement, prepareLineReplacement
} = require("../tools/overwrite-lines/text-operations");

const { normalizeLineEndings } = require("../tools/text-utils");
const { replaceLineRange } = require("./line-operations");

const {
    assertArguments, checkpointFor, integerArgument, toolFailure,
    proposedDocument, editResult, verifyDocumentHash
} = require("./tool-utils");

const ARGUMENTS = [
    "path", "start", "endExclude", "startsWith", "expectedRange",
    "expectedHash", "content", "expectedContent"
];

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ARGUMENTS);
        verifyDocumentHash(snapshot, args.expectedHash);

        if (args.start === undefined || args.endExclude === undefined) {
            throw new Error("start and endExclude are required.");
        }

        integerArgument(args.start, "start");
        integerArgument(args.endExclude, "endExclude");

        if (args.startsWith !== undefined && typeof args.startsWith !== "string") {
            throw new Error("startsWith must be text.");
        }

        const { start, end, expectedRange } = parseLineReplacement(args);
        const { newLines, updatedLines } = prepareLineReplacement(
            snapshot, args, start, end, expectedRange
        );

        checkpoint();

        const updated = replaceLineRange(snapshot, start, end, newLines, checkpoint);
        const expected = updatedLines.join("\n") +
            (updatedLines.length && snapshot.hasFinalNewline ? "\n" : "");

        if (normalizeLineEndings(updated) !== expected) {
            throw new Error("Line reconstruction produced inconsistent content.");
        }

        const proposal = proposedDocument(snapshot, updated, checkpoint);

        return editResult(undefined, proposal, {
            prefix: `${end - start} lines replaced with ${newLines.length} lines\r\n` +
                (proposal.changed ? "Proposed working-copy edit.\r\n" : "Document unchanged.\r\n") +
                `SHA-256: ${proposal.hash}\r\n`
        });
    } catch (error) {
        return toolFailure("overwrite-lines", error);
    }
}

module.exports = { run };