const { success } = require("../tools/tool-result");
const {
    assertArguments, checkpointFor, toolFailure
} = require("./tool-utils");

const DOCUMENTATION = Object.freeze({
    read: [
        '~~:read path="agent-input" start=0 lines=100',
        "Returns document metadata, SHA-256 and selected logical lines.",
        "start is zero-based and defaults to 0.",
        "lines is optional; omission reads the remainder."
    ],
    search: [
        '~~:search path="agent-input" query="text" regex=false caseSensitive=false linesAround=0 maxEntries=40',
        "Searches logical document lines, not project files.",
        "query must be nonempty. regex and caseSensitive default to false.",
        "linesAround must be nonnegative; maxEntries must be positive.",
        "Match locations are reported using one-based line numbers."
    ],
    replace: [
        '~~:replace path="agent-input" count=0 expected=1',
        "Requires two fenced payloads: old content and new content.",
        "Old content must be nonempty. Matching is literal by default.",
        "count defaults to 1; count=0 selects all nonoverlapping matches.",
        "expected checks the number of selected matches.",
        "Zero matches fail unless expected=0.",
        "Optional expectedHash guards the exact current working copy.",
        "dryRun=true previews changes without modifying the working copy.",
        "whitespaceInsensitive=true matches complete logical lines.",
        "Whitespace-insensitive edits require expectedHash and expected=1.",
        "Ambiguous whitespace-insensitive matches are rejected.",
        "Matching normalizes line endings; inserted payload endings are preserved.",
        "Unrelated source text and line endings are preserved."
    ],
    "overwrite-lines": [
        '~~:overwrite-lines path="agent-input" start=10 endExclude=15 expectedRange=true',
        "Uses zero-based, end-exclusive logical line ranges.",
        "start and endExclude are required.",
        "Requires one fenced replacement payload.",
        "expectedRange=true requires two payloads: original range and replacement.",
        "Optional startsWith checks the first selected line.",
        "Optional expectedHash guards the current working copy.",
        "Equal bounds insert lines; empty replacement deletes the selected range.",
        "Preserves unchanged line endings and the final-newline convention."
    ],
    patch: [
        '~~:patch path="agent-input" dryRun=true',
        "Requires one fenced unified diff.",
        "Optional expectedHash guards the current working copy.",
        "dryRun defaults to false.",
        "All hunks must match exact coordinates and context; no fuzzy matching.",
        "File headers are descriptive and cannot select another target.",
        "File creation and deletion headers are not supported.",
        "Preserves unchanged context lines and the final-newline convention."
    ],
    echo: [
        "~~:echo message",
        "Returns literal text. Does not execute commands."
    ],
    help: [
        "~~:help",
        '~~:help tool="replace"',
        "Lists supported Hotfix tools or returns their documentation.",
        "Only the tool argument is supported. Names are case-sensitive."
    ]
});

function listDocumentation() {
    return [
        `Available Hotfix tools: ${Object.keys(DOCUMENTATION).join(", ")}`,
        "Document target: agent-input",
        "Hashes use the exact canonical source encoded as UTF-8.",
        "Hotfix tools do not execute Agent input or access project files.",
        "Successful Fix clears instructions and returns to Agent Raw. History retains the executed instructions.",
        "Failed, cancelled or rejected corrections retain their instructions.",
        "Sections support title, maxOutputChars, maxLineLength, truncateDirection, timeout, combineLines and error.",
        "Unspecified settings reset per section. Defaults: empty title, unlimited limits and timeout, truncateDirection=end, combineLines=false, error=stop.",
        "Timeout is cumulative milliseconds. No interactive deadline suspension is available.",
        "Error policies: stop, skip-section, continue-next-tool. Any failure or timeout prevents publication.",
        "Raw retains output. Processed applies compression, line limits and then section budgets. Structural metadata bypasses line limits but consumes the budget.",
        "Output limits never stop execution. The final run footer is outside the section budget.",
        "Compression uses BLANK_LINES, COMMON_PREFIX and LITERAL encoding shared with Agent output.",
        'Retrieve documentation: ~~:help tool="replace"'
    ].join("\r\n") + "\r\n";
}

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ["tool"], false);

        if (args.tool === undefined) {
            return success(listDocumentation());
        }

        if (typeof args.tool !== "string" || !Object.hasOwn(DOCUMENTATION, args.tool)) {
            throw new Error("Unknown Hotfix documentation name. Use ~~:help to list supported tools.");
        }

        const output = DOCUMENTATION[args.tool].join("\r\n") + "\r\n";

        checkpoint();

        return success(output);
    } catch (error) {
        return toolFailure("help", error);
    }
}

module.exports = { run };