const textProcessor = require("./modules/text/processor");

const tools = {
    echo: require("./tools/echo"),
    write: require("./tools/write"),
    read: require("./tools/read"),
    delete: require("./tools/delete"),
    replace: require("./tools/replace"),
    "overwrite-lines": require("./tools/overwrite-lines"),
    pwsh: require("./tools/pwsh"),
    tree: require("./tools/tree"),
    git: require("./tools/git"),
    search: require("./tools/search")
};

function parseArgs(raw) {
    const result = {};
    const regex = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
    let match;

    while ((match = regex.exec(raw)) !== null) {
        result[match[1]] = match[2] ?? match[3] ?? match[4];
    }

    return result;
}

function getToolHeader(line) {
    const match = line.match(/^:([a-zA-Z][\w-]*)(?:[ \t]+(.+?))?[ \t]*$/);
    if (!match) return null;

    const type = match[1].toLowerCase();
    if (!Object.hasOwn(tools, type)) return null;

    const rawArgs = match[2] ?? "";
    return { type, rawArgs };
}

function splitLines(value) {
    return value.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ?? [];
}

function lineText(line) {
    return line.replace(/(?:\r\n|\r|\n)$/, "");
}

function parseFence(lines, index, baseIndex) {
    while (index < lines.length && /^[ \t]*(?:\r\n|\r|\n)$/.test(lines[index])) index++;

    const opening = lineText(lines[index] ?? "");
    const openingMatch = opening.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);

    if (!openingMatch) {
        throw { agentParseError: true, index: baseIndex + lines.slice(0, index).join("").length, message: "Missing opening code fence." };
    }

    const fenceChar = openingMatch[1][0];
    const fenceLength = openingMatch[1].length;

    index++;
    let content = "";

    while (index < lines.length) {
        const current = lineText(lines[index]);
        const closingMatch = current.match(/^[ \t]*(`+|~+)[ \t]*$/);

        if (closingMatch && closingMatch[1][0] === fenceChar && closingMatch[1].length >= fenceLength) {
            content = content.replace(/(?:\r\n|\r|\n)$/, "");
            return { content, nextIndex: index + 1 };
        }

        content += lines[index++];
    }

    throw { agentParseError: true, index: baseIndex + lines.join("").length, message: "Missing closing code fence." };
}
function parseSection(value, baseIndex = 0) {
    const lines = splitLines(value);
    const result = [];
    let unknown = "";

    function flushUnknown() {
        if (unknown.length) {
            result.push({ type: "unknown", value: unknown });
            unknown = "";
        }
    }

    for (let i = 0; i < lines.length;) {
        const header = getToolHeader(lineText(lines[i]));

        if (!header) {
            unknown += lines[i++];
            continue;
        }

        const toolOffset = lines.slice(0, i).join("").length;
        flushUnknown();
        i++;

        const args = parseArgs(header.rawArgs);

        if (header.type === "write") {
            const block = parseFence(lines, i, baseIndex + toolOffset);
            i = block.nextIndex;
            result.push({ type: "write", args, value: block.content, validCodeBlock: true });
            continue;
        }

        if (header.type === "replace") {
            const oldBlock = parseFence(lines, i, baseIndex + toolOffset);
            const newBlock = parseFence(lines, oldBlock.nextIndex, baseIndex + toolOffset);

            i = newBlock.nextIndex;
            result.push({ type: "replace", args, oldContent: oldBlock.content, newContent: newBlock.content });
            continue;
        }

        if (header.type === "overwrite-lines" || header.type === "pwsh") {
            const block = parseFence(lines, i, baseIndex + toolOffset);
            i = block.nextIndex;

            result.push({ type: header.type, args, value: block.content });
            continue;
        }

        result.push({ type: header.type, args, value: header.rawArgs });
    }

    flushUnknown();
    return result;
}

function cleanInput(input) {
    return input.replace(/\\+[ \t]*(?=\r\n|\r|\n|$)/g, "");
}

function parse(input) {
    if (typeof input !== "string") return { ok: false, error: "Invalid input.", line: 1, column: 1 };

    input = cleanInput(input);

    const starts = Array.from(input.matchAll(/^@agent-start[ \t]*\r?$/gm));
    const ends = Array.from(input.matchAll(/^@agent-end[ \t]*\r?$/gm));

    function position(index) {
        const parts = input.slice(0, index).split(/\r\n|\r|\n/);
        return { line: parts.length, column: Array.from(parts.at(-1)).length + 1 };
    }

    function fail(index, error) {
        return { ok: false, error, ...position(index), cleanedInput: input };
    }

    if (!starts.length) {
        if (ends.length) return fail(ends[0].index, "@agent-end appears before @agent-start");
        return fail(input.length, "Missing @agent-start marker");
    }

    if (starts.length > 1) return fail(starts[1].index, "Duplicate @agent-start marker");
    if (!ends.length) return fail(input.length, "Missing @agent-end marker");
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
    const afterEnd = skipEnding(end.index + end[0].length);

    const modules = [];
    const before = input.slice(0, start.index);
    const inside = input.slice(contentStart, end.index);
    const after = input.slice(afterEnd);

    if (before.length) modules.push({ type: "text", value: before });

    try {
        modules.push(...parseSection(inside, contentStart));
    } catch (error) {
        if (error.agentParseError) return fail(error.index, error.message);
        throw error;
    }

    if (after.length) modules.push({ type: "text", value: after });

    return { ok: true, modules, cleanedInput: input };
}

function run({ input, cwd, onOutput, onExit }) {
    return textProcessor.run({ input, cwd, tools, onOutput, onExit });
}

module.exports = { parse, run, stop: textProcessor.stop };


