const {
    MIN_BLANK_LINES,
    MAX_BLANK_GROUP_LINES,
    LITERAL_ESCAPE,
    RESERVED_PREFIXES
} = require("../../agent/modules/text/compression-format");

const ENDINGS = {
    L: "\n",
    C: "\r\n",
    R: "\r"
};

function splitLines(source) {
    const parts = source.split(/(\r\n|\r|\n)/);
    const lines = [];

    for (let i = 0; i + 1 < parts.length; i += 2) {
        lines.push({ text: parts[i], ending: parts[i + 1] });
    }

    if (parts.at(-1)) {
        lines.push({ text: parts.at(-1), ending: "" });
    }

    return lines;
}

// Reference decoder for one compression-enabled tool's output.
// This is a test oracle, not a renderer or runtime decompression path.
function decodeCompression(source) {
    const lines = splitLines(source);
    const output = [];

    for (let i = 0; i < lines.length; i++) {
        const { text, ending } = lines[i];

        if (text.startsWith(LITERAL_ESCAPE)) {
            output.push(text.slice(LITERAL_ESCAPE.length), ending);
            continue;
        }

        const blank = /^\[BLANK_LINES count=(\d+)(?: endings="([LCR]+)")?\]$/.exec(text);

        if (blank) {
            const count = Number(blank[1]);
            const codes = blank[2];

            if (!Number.isSafeInteger(count) ||
                count < MIN_BLANK_LINES ||
                count > MAX_BLANK_GROUP_LINES ||
                !ending ||
                (codes !== undefined && codes.length !== count)) {
                throw new Error("Invalid blank-line marker.");
            }

            if (codes === undefined) {
                output.push(ending.repeat(count));
            } else {
                output.push([...codes].map(code => ENDINGS[code]).join(""));
            }

            continue;
        }

        // Common-prefix decoding is defined here for the next
        // implementation stage, independently of the grouping algorithm.
        const prefix = /^\[COMMON_PREFIX count=(\d+) prefix=("(?:[^"\\]|\\.)*")\]$/.exec(text);

        if (prefix) {
            const count = Number(prefix[1]);
            const shared = JSON.parse(prefix[2]);

            if (!Number.isSafeInteger(count) || count < 2 ||
                !shared.length || !ending || i + count >= lines.length) {
                throw new Error("Invalid common-prefix marker.");
            }

            for (let offset = 0; offset < count; offset++) {
                const suffix = lines[++i];

                if (!suffix.text.startsWith("|")) {
                    throw new Error("Invalid common-prefix suffix.");
                }

                output.push(shared, suffix.text.slice(1), suffix.ending);
            }

            continue;
        }

        if (RESERVED_PREFIXES.some(prefix => text.startsWith(prefix))) {
            throw new Error("Unescaped or malformed compression marker.");
        }

        output.push(text, ending);
    }

    return output.join("");
}

module.exports = { decodeCompression };