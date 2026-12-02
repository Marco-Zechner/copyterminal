const { success, failure } = require("../tools/tool-result");
const { normalizeLineEndings } = require("../tools/text-utils");
const {
    parseCount, parseBoolean, getLineStarts, findExactMatches,
    findWhitespaceMatches, describeMatches, describeMismatch, describePreview
} = require("../tools/replace/text-operations");

const { applySourceEdits } = require("./document");
const {
    assertArguments, checkpointFor, toolFailure,
    proposedDocument, editResult, verifyDocumentHash
} = require("./tool-utils");

const ARGUMENTS = [
    "path", "count", "expected", "expectedHash", "dryRun",
    "whitespaceInsensitive", "oldContent", "newContent"
];

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ARGUMENTS);
        verifyDocumentHash(snapshot, args.expectedHash);

        const count = parseCount(args.count, "count", 1);
        const expected = parseCount(args.expected, "expected", undefined);
        const dryRun = parseBoolean(args.dryRun, "dryRun");
        const whitespaceInsensitive = parseBoolean(args.whitespaceInsensitive, "whitespaceInsensitive");
        const limit = count === 0 ? Infinity : count;

        if (typeof args.oldContent !== "string" || typeof args.newContent !== "string") {
            throw new Error("Old and new content must be text.");
        }

        const oldContent = normalizeLineEndings(args.oldContent);

        if (!oldContent.length) {
            throw new Error("Old content cannot be empty.");
        }

        if (expected !== undefined && expected > limit) {
            throw new Error("expected cannot exceed the replacement count limit.");
        }

        if (whitespaceInsensitive) {
            if (oldContent.endsWith("\n")) {
                throw new Error("Whitespace-insensitive old content must not end with a line terminator.");
            }

            if (!dryRun && (args.expectedHash === undefined || expected !== 1)) {
                throw new Error("Whitespace-insensitive edits require expectedHash and expected=1. Preview with dryRun=true first.");
            }
        }

        const source = snapshot.normalized;
        const starts = getLineStarts(snapshot.lines, checkpoint);

        const matches = whitespaceInsensitive
            ? findWhitespaceMatches(snapshot.lines, oldContent, checkpoint)
            : findExactMatches(source, oldContent, limit, checkpoint);

        checkpoint();

        const locations = describeMatches(matches, starts);

        if (whitespaceInsensitive && matches.length > 1) {
            throw new Error(`Ambiguous whitespace-insensitive match: multiple candidates at original lines ${locations}. Document was not modified.`);
        }

        if (!matches.length) {
            if (expected === 0) {
                return {
                    ...success(undefined, undefined, {
                        prefix: `0 replacements - expected zero; document unchanged.\r\nSHA-256: ${snapshot.hash}\r\n`
                    }),
                    changed: false,
                    proposedHash: snapshot.hash
                };
            }

            const hint = whitespaceInsensitive ? "" : describeMismatch(snapshot.lines, oldContent, starts, checkpoint);
            const message = `0 replacements: old content not found.${hint}`;

            return failure(message, undefined, undefined, {
                prefix: `[Hotfix replace error] ${message}\r\nSHA-256: ${snapshot.hash}\r\n`
            });
        }

        if (expected !== undefined && matches.length !== expected) {
            throw new Error(`Replacement count mismatch: expected ${expected}, found ${matches.length} selected matches at original lines ${locations}. Document was not modified.`);
        }

        const edits = matches.map(match => ({
            start: match.start,
            end: match.end,
            text: args.newContent
        }));

        const updated = applySourceEdits(snapshot, edits, checkpoint);
        const proposal = proposedDocument(snapshot, updated, checkpoint);

        if (dryRun) {
            return {
                ...success(describePreview(source, args.newContent, matches, starts), undefined, {
                    prefix: `Dry run: ${matches.length} proposed replacements - no document changes.\r\n` +
                        `Match lines (1-based): ${locations}\r\n`,
                    suffix: `Current SHA-256: ${snapshot.hash}\r\n` +
                        `Proposed SHA-256: ${proposal.hash}\r\n`
                }),
                changed: false,
                proposedHash: proposal.hash,
                dryRun: true
            };
        }

        return editResult(undefined, proposal, {
            prefix: `${matches.length} replacements - ${updated.length} chars\r\n` +
                `Match lines (1-based): ${locations}\r\n` +
                (proposal.changed ? "Proposed working-copy edit.\r\n" : "Document unchanged.\r\n") +
                `SHA-256: ${proposal.hash}\r\n`
        });
    } catch (error) {
        return toolFailure("replace", error);
    }
}

module.exports = { run };