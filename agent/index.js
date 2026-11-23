const textProcessor = require("./modules/text/processor");

function getPosition(input, index) {
    const lines = input.slice(0, index).split(/\r\n|\r|\n/);
    return { line: lines.length, column: Array.from(lines[lines.length - 1]).length + 1 };
}

function fail(input, index, error) {
    return { ok: false, error, ...getPosition(input, index) };
}

function skipLineEnding(input, index) {
    if (input.startsWith("\r\n", index)) return index + 2;
    if (input[index] === "\r" || input[index] === "\n") return index + 1;
    return index;
}

function parse(input) {
    if (typeof input !== "string") return { ok: false, error: "Invalid input.", line: 1, column: 1 };

    const starts = Array.from(input.matchAll(/^@agent-start[ \t]*\r?$/gm));
    const ends = Array.from(input.matchAll(/^@agent-end[ \t]*\r?$/gm));

    if (starts.length === 0) {
        if (ends.length > 0) return fail(input, ends[0].index, "@agent-end appears before @agent-start");
        return fail(input, input.length, "Missing @agent-start marker");
    }

    if (starts.length > 1) return fail(input, starts[1].index, "Duplicate @agent-start marker");

    if (ends.length === 0) return fail(input, input.length, "Missing @agent-end marker");

    if (ends.length > 1) return fail(input, ends[1].index, "Duplicate @agent-end marker");

    const start = starts[0];
    const end = ends[0];

    if (end.index <= start.index) {
        return fail(input, end.index, "@agent-end appears before @agent-start");
    }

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
