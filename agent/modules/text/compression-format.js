const MIN_BLANK_LINES = 6;
const MAX_BLANK_GROUP_LINES = 4096;

const LITERAL_ESCAPE = "[LITERAL] ";

const RESERVED_PREFIXES = Object.freeze([
    "[BLANK_LINES",
    "[COMMON_PREFIX",
    "[LITERAL]"
]);

const ENDING_CODES = Object.freeze({
    "\n": "L",
    "\r\n": "C",
    "\r": "R"
});

function escapeLiteral(record) {
    if (record.kind !== "content" || record.continued || !record.text) {
        return record;
    }

    const reserved = RESERVED_PREFIXES.some(prefix =>
        record.text.startsWith(prefix) ||
        (!record.final && prefix.startsWith(record.text))
    );

    if (!reserved) return record;

    // The second condition also protects an oversized line whose
    // first fragment ends in the middle of a reserved prefix.
    return { ...record, literalEscape: true, text: LITERAL_ESCAPE + record.text };
}

function encodeBlankRun(endings) {
    if (!Array.isArray(endings) ||
        endings.length < MIN_BLANK_LINES ||
        endings.length > MAX_BLANK_GROUP_LINES ||
        endings.some(ending => !Object.hasOwn(ENDING_CODES, ending))) {
        throw new Error("Invalid blank-line compression group.");
    }

    const first = endings[0];
    const uniform = endings.every(ending => ending === first);

    // Uniform runs inherit the marker's ending. Mixed runs carry
    // an explicit sequence of LF, CRLF and standalone CR codes.
    const mixed = uniform ? "" :
        ` endings="${endings.map(ending => ENDING_CODES[ending]).join("")}"`;

    return {
        kind: "structural",
        decorationKind: "compression",
        text: `[BLANK_LINES count=${endings.length}${mixed}]`,
        ending: uniform ? first : "\n",
        continued: false,
        final: true
    };
}

module.exports = {
    MIN_BLANK_LINES,
    MAX_BLANK_GROUP_LINES,
    LITERAL_ESCAPE,
    RESERVED_PREFIXES,
    escapeLiteral,
    encodeBlankRun
};