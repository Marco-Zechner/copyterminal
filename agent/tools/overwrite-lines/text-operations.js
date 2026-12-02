const { validateExpectedHash, normalizeLineEndings } = require("../text-utils");

function parseLineReplacement(args) {
    const expectedRange = args.expectedRange === true || args.expectedRange === "true";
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

    return { start, end, expectedRange };
}

function prepareLineReplacement(original, args, start, end, expectedRange) {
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

    return { newLines, updatedLines };
}

module.exports = { parseLineReplacement, prepareLineReplacement };