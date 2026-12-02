const {
    resolveFile, readTextSnapshot, normalizeLineEndings, assertEditableText,
    validateExpectedHash, verifyExpectedHash, preserveTextFormat,
    encodeText, atomicWriteFile, sha256, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");

const ALLOWED_ARGS = new Set([
    "path", "count", "expected", "expectedHash", "dryRun",
    "whitespaceInsensitive", "oldContent", "newContent"
]);

const {
    parseCount, parseBoolean, getLineStarts, findExactMatches,
    findWhitespaceMatches, describeMatches, describeMismatch,
    applyMatches, describePreview
} = require("./text-operations");

function run(args = {}, context = {}) {
    const call = toolCall("replace", `path="${args.path}"` +
        ["count", "expected", "expectedHash", "dryRun", "whitespaceInsensitive"]
            .filter(key => args[key] !== undefined)
            .map(key => ` ${key}=${args[key]}`).join(""));

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        for (const key of Object.keys(args)) {
            if (!ALLOWED_ARGS.has(key)) throw new Error(`Unknown replace argument: ${key}`);
        }

        validateExpectedHash(args.expectedHash);

        const count = parseCount(args.count, "count", 1);
        const expected = parseCount(args.expected, "expected", undefined);
        const dryRun = parseBoolean(args.dryRun, "dryRun");
        const whitespaceInsensitive = parseBoolean(args.whitespaceInsensitive, "whitespaceInsensitive");
        const limit = count === 0 ? Infinity : count;

        if (typeof args.oldContent !== "string" || typeof args.newContent !== "string") {
            throw new Error("Old and new content must be text.");
        }

        const oldContent = normalizeLineEndings(args.oldContent);
        const newContent = normalizeLineEndings(args.newContent);

        if (!oldContent.length) throw new Error("Old content cannot be empty.");

        if (expected !== undefined && expected > limit) {
            throw new Error("expected cannot exceed the replacement count limit.");
        }

        if (whitespaceInsensitive) {
            if (oldContent.endsWith("\n")) {
                throw new Error("Whitespace-insensitive old content must not end with a line terminator.");
            }

            if (!dryRun && (args.expectedHash === undefined || expected !== 1)) {
                throw new Error("Whitespace-insensitive writes require expectedHash and expected=1. Preview with dryRun=true first.");
            }
        }

        checkpoint();

        const file = resolveFile(args.path, context.cwd);
        const original = readTextSnapshot(file);

        checkpoint();

        verifyExpectedHash(original, args.expectedHash);
        assertEditableText(original);

        const source = normalizeLineEndings(original.text);
        const starts = getLineStarts(original.lines, checkpoint);

        const matches = whitespaceInsensitive
            ? findWhitespaceMatches(original.lines, oldContent, checkpoint)
            : findExactMatches(source, oldContent, limit, checkpoint);

        checkpoint();

        const locations = describeMatches(matches, starts);

        if (whitespaceInsensitive && matches.length > 1) {
            throw new Error(`Ambiguous whitespace-insensitive match: multiple candidates at original lines ${locations}. File was not modified.`);
        }

        if (!matches.length) {
            const hint = whitespaceInsensitive ? "" : describeMismatch(original.lines, oldContent, starts, checkpoint);

            checkpoint();

            if (expected === 0) {
                return success(undefined, undefined, {
                    prefix: `${call}0 replacements - expected zero; file unchanged.\r\nSHA-256: ${original.hash}\r\n`
                });
            }

            const message = `0 replacements: old content not found.${hint}`;
            return failure(message, undefined, undefined, {
                prefix: `${call}[replace error] ${message}\r\nSHA-256: ${original.hash}\r\n`
            });
        }

        if (expected !== undefined && matches.length !== expected) {
            throw new Error(`Replacement count mismatch: expected ${expected}, found ${matches.length} selected matches at original lines ${locations}. File was not modified.`);
        }

        const updated = preserveTextFormat(applyMatches(source, newContent, matches, checkpoint), original);

        checkpoint();

        const bytes = encodeText(updated, original);
        const proposedHash = sha256(bytes);

        checkpoint();

        if (dryRun) {
            return success(describePreview(source, newContent, matches, starts), undefined, {
                prefix: `${call}Dry run: ${matches.length} proposed replacements - no file changes.\r\n` +
                    `Match lines (1-based): ${locations}\r\n`,
                suffix: `Current SHA-256: ${original.hash}\r\n` +
                    `Proposed SHA-256: ${proposedHash}\r\n` +
                    "Original file formatting will be preserved.\r\n"
            });
        }

        const unchanged = proposedHash === original.hash;
        const hash = unchanged ? original.hash : atomicWriteFile(file, bytes, {
            original, expectedHash: args.expectedHash, signal: context.signal, checkpoint
        });

        return success(undefined, undefined, {
            prefix: `${call}${matches.length} replacements - ${updated.length} chars\r\n` +
                `Match lines (1-based): ${locations}\r\n` +
                (unchanged ? "File unchanged: replacement produced identical bytes.\r\n" : "") +
                `SHA-256: ${hash}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[replace error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };