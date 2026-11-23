const textProcessor = require("./modules/text/processor");

function skipLineEnding(input, index) {
    if (input.startsWith("\r\n", index)) return index + 2;
    if (input[index] === "\r" || input[index] === "\n") return index + 1;
    return index;
}

function parse(input) {
    if (typeof input !== "string") {
        return { ok: false, error: "Invalid input." };
    }

    const starts = Array.from(input.matchAll(/^@agent-start[ \t]*\r?$/gm));
    const ends = Array.from(input.matchAll(/^@agent-end[ \t]*\r?$/gm));

    if (starts.length !== 1) {
        return { ok: false, error: "Expected exactly one @agent-start marker." };
    }

    if (ends.length !== 1 || ends[0].index <= starts[0].index) {
        return { ok: false, error: "Expected exactly one @agent-end marker after @agent-start." };
    }

    const start = starts[0];
    const end = ends[0];

    const contentStart = skipLineEnding(input, start.index + start[0].length);
    const contentEnd = end.index;
    const afterEnd = skipLineEnding(input, end.index + end[0].length);

    return {
        ok: true,
        rawBefore: input.slice(0, start.index),
        agentContent: input.slice(contentStart, contentEnd),
        rawAfter: input.slice(afterEnd)
    };
}

module.exports = {
    parse,
    run: textProcessor.run,
    stop: textProcessor.stop
};
