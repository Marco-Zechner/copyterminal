const { success } = require("../tools/tool-result");
const { parseBoolean } = require("../tools/replace/text-operations");
const { createLineMatcher, scanMatchingLines } = require("../tools/search/text-search");
const {
    assertArguments, checkpointFor, integerArgument,
    toolFailure
} = require("./tool-utils");

const ARGUMENTS = ["path", "query", "regex", "caseSensitive", "linesAround", "maxEntries"];

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ARGUMENTS);

        if (typeof args.query !== "string" || !args.query.length) {
            throw new Error("Missing query argument.");
        }

        const regexMode = parseBoolean(args.regex, "regex");
        const caseSensitive = parseBoolean(args.caseSensitive, "caseSensitive");
        const linesAround = integerArgument(args.linesAround, "linesAround", 0);
        const maxEntries = integerArgument(args.maxEntries, "maxEntries", 40, 1);

        const matches = createLineMatcher(args.query, regexMode, caseSensitive);
        const parts = [];

        const count = scanMatchingLines(snapshot.lines, matches, linesAround, maxEntries, checkpoint, result => {
            parts.push(`DOCUMENT "agent-input":${result.line}\r\n`);

            for (let i = 0; i < result.lines.length; i++) {
                if ((i & 255) === 0) checkpoint();

                const marker = i === result.matchIndex ? ">" : " ";
                const number = String(result.from + i).padStart(5);

                parts.push(`${marker} ${number} | ${result.lines[i]}\r\n`);
            }

            parts.push("\r\n");
        });

        if (!count) {
            parts.push("[NO MATCHES] No matching lines found in Agent input.\r\n");
        }

        const incomplete = count >= maxEntries;

        parts.push(`Matches found: ${incomplete ? "at least " : ""}${count}\r\n`);
        parts.push(`Matches displayed: ${count}\r\n`);

        if (incomplete) {
            parts.push(`[ENTRY LIMIT] Stopped after maxEntries=${maxEntries} matches; additional matches may exist.\r\n`);
        }

        checkpoint();

        return success(parts.join(""), undefined, {
            prefix: `TARGET "agent-input"\r\n` +
                `SHA-256: ${snapshot.hash}\r\n` +
                `SEARCH ${JSON.stringify(args.query)} (${regexMode ? "regex" : "literal"}, ${caseSensitive ? "case-sensitive" : "case-insensitive"})\r\n\r\n`
        });
    } catch (error) {
        return toolFailure("search", error);
    }
}

module.exports = { run };