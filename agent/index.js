const textProcessor = require("./modules/text/processor");
const tools = {
    echo: require("./tools/echo")
};

function linesWithEndings(value) {
    return value.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(x => x.length > 0) ?? [];
}

function makeTextModule(type, value) {
    return { type, value };
}

function parseSection(value) {
    const result = [];
    let unknown = "";

    function flushUnknown() {
        if (unknown.length > 0) {
            result.push(makeTextModule("unknown", unknown));
            unknown = "";
        }
    }

    for (const line of linesWithEndings(value)) {
        const match = line.match(/^:([a-zA-Z][\w-]*)(?:[ \t]+(.*?))?(\r\n|\r|\n)?$/);
        const name = match?.[1]?.toLowerCase();

        if (match && Object.hasOwn(tools, name)) {
            flushUnknown();

            let args = match[2] ?? "";
            args = args.replace(/`(["'].*["'])`$/, "$1");

            result.push({ type: name, value: args, tool: name });
        } else {
            unknown += line;
        }
    }

    flushUnknown();
    return result;
}

function parse(input) {
    if (typeof input !== "string") {
        return { ok: false, error: "Invalid input.", line: 1, column: 1 };
    }

    const starts = Array.from(input.matchAll(/^@agent-start[ \t]*\r?$/gm));
    const ends = Array.from(input.matchAll(/^@agent-end[ \t]*\r?$/gm));

    function position(index) {
        const parts = input.slice(0, index).split(/\r\n|\r|\n/);
        return { line: parts.length, column: Array.from(parts.at(-1)).length + 1 };
    }

    function fail(index, error) {
        return { ok: false, error, ...position(index) };
    }

    if (starts.length === 0) {
        if (ends.length) return fail(ends[0].index, "@agent-end appears before @agent-start");
        return fail(input.length, "Missing @agent-start marker");
    }

    if (starts.length > 1) return fail(starts[1].index, "Duplicate @agent-start marker");
    if (ends.length === 0) return fail(input.length, "Missing @agent-end marker");
    if (ends.length > 1) return fail(ends[1].index, "Duplicate @agent-end marker");

    const start = starts[0];
    const end = ends[0];

    if (end.index <= start.index) return fail(end.index, "@agent-end appears before @agent-start");

    function skipEnding(index) {
        if (input.startsWith("\r\n", index)) return index + 2;
        if (input[index] === "\r" || input[index] === "\n") return index + 1;
        return index;
    }

    const contentStart = skipEnding(start.index + start[0].length);
    const contentEnd = end.index;
    const afterEnd = skipEnding(end.index + end[0].length);

    const modules = [];

    const before = input.slice(0, start.index);
    if (before.length) modules.push(makeTextModule("text", before));

    modules.push(...parseSection(input.slice(contentStart, contentEnd)));

    const after = input.slice(afterEnd);
    if (after.length) modules.push(makeTextModule("text", after));

    return { ok: true, modules };
}

function run({ input, onOutput, onExit }) {
    return textProcessor.run({ input, tools, onOutput, onExit });
}

module.exports = { parse, run, stop: textProcessor.stop };
