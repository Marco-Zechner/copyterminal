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

function parseCount(value, name, fallback) {
    if (value === undefined) return fallback;

    const validType = typeof value === "number" ||
        (typeof value === "string" && /^\d+$/.test(value));

    if (!validType || !Number.isSafeInteger(Number(value)) || Number(value) < 0) {
        throw new Error(`${name} must be a non-negative safe integer.`);
    }

    return Number(value);
}

function parseBoolean(value, name) {
    if (value === undefined || value === false || value === "false") return false;
    if (value === true || value === "true") return true;

    throw new Error(`${name} must be true or false.`);
}

function getLineStarts(lines, checkpoint) {
    const starts = [];
    let offset = 0;

    for (const line of lines) {
        if (starts.length % 256 === 0) checkpoint();

        starts.push(offset);
        offset += line.length + 1;
    }

    return starts;
}

function lineNumberAt(starts, position) {
    let low = 0, high = starts.length;

    while (low < high) {
        const middle = Math.floor((low + high) / 2);

        if (starts[middle] <= position) low = middle + 1;
        else high = middle;
    }

    return Math.max(1, low);
}

function findExactMatches(source, search, limit, checkpoint) {
    const matches = [];
    let position = 0;

    while (matches.length < limit) {
        if (matches.length % 256 === 0) checkpoint();

        const found = source.indexOf(search, position);
        if (found === -1) break;

        matches.push({ start: found, end: found + search.length });
        position = found + search.length;
    }

    return matches;
}

// Ignore indentation, trailing spaces and differences in horizontal
// whitespace runs. Do not ignore line boundaries or letter case.
function normalizeWhitespace(line) {
    return line.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[ \t]+/g, " ");
}

function findWhitespaceMatches(lines, search, checkpoint, limit = 2) {
    function normalizeLines(input) {
        return input.map((line, index) => {
            if (index % 256 === 0) checkpoint();

            return normalizeWhitespace(line);
        });
    }

    const wanted = normalizeLines(search.split("\n"));

    if (!wanted.some(Boolean)) {
        throw new Error("Whitespace-insensitive matching requires non-whitespace old content.");
    }

    const normalized = normalizeLines(lines);
    const source = "\n" + normalized.join("\n") + "\n";
    const needle = "\n" + wanted.join("\n") + "\n";

    checkpoint();

    const normalizedStarts = getLineStarts(normalized, checkpoint);
    const originalStarts = getLineStarts(lines, checkpoint);

    const matches = [];
    let position = 0;

    while (matches.length < limit) {
        checkpoint();

        const found = source.indexOf(needle, position);
        if (found === -1) break;

        const first = lineNumberAt(normalizedStarts, found) - 1;
        const last = first + wanted.length - 1;

        if (last < lines.length) {
            matches.push({
                start: originalStarts[first],
                end: originalStarts[last] + lines[last].length
            });
        }

        // Detect overlapping candidates as well.
        position = found + 1;
    }

    return matches;
}

function describeMatches(matches, starts) {
    if (!matches.length) return "none";

    const maximum = 40;
    const numbers = matches.slice(0, maximum).map(match =>
        lineNumberAt(starts, match.start)
    );

    const omitted = matches.length - numbers.length;

    return numbers.join(", ") + (omitted > 0 ? ` (+${omitted} more)` : "");
}

function describeMismatch(lines, search, starts, checkpoint) {
    checkpoint();
    const candidate = search.replace(/\n$/, "");

    if (!candidate.split("\n").some(line => normalizeWhitespace(line))) {
        return "";
    }

    const matches = findWhitespaceMatches(lines, candidate, checkpoint, 2);

    checkpoint();

    if (!matches.length) return "";

    return `\r\nPossible whitespace-insensitive whole-line match${matches.length > 1 ? "es" : ""} at original line${matches.length > 1 ? "s" : ""}: ${describeMatches(matches, starts)}.` +
        "\r\nCheck indentation, tabs and trailing spaces. No fuzzy replacement was applied.";
}

function applyMatches(source, replacement, matches, checkpoint) {
    const parts = [];
    let position = 0;

    for (let i = 0; i < matches.length; i++) {
        if (i % 256 === 0) checkpoint();

        const match = matches[i];

        parts.push(source.slice(position, match.start), replacement);
        position = match.end;
    }

    parts.push(source.slice(position));

    return parts.join("");
}

function previewText(text) {
    const limit = 500;
    return JSON.stringify(text.slice(0, limit)) +
        (text.length > limit ? ` (+${text.length - limit} chars omitted)` : "");
}

function describePreview(source, replacement, matches, starts) {
    const maximum = 5;
    const lines = [];

    for (const match of matches.slice(0, maximum)) {
        lines.push(
            `Original line ${lineNumberAt(starts, match.start)}:`,
            `  Before: ${previewText(source.slice(match.start, match.end))}`,
            `  After:  ${previewText(replacement)}`
        );
    }

    if (matches.length > maximum) {
        lines.push(`${matches.length - maximum} additional previews omitted.`);
    }

    return lines.length ? lines.join("\r\n") + "\r\n" : "";
}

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