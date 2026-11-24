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
    search: require("./tools/search"),
    section: require("./tools/section")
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

    if (!/^[ \t]*```[^\r\n]*$/.test(opening)) {
        throw { agentParseError: true, index: baseIndex + lines.slice(0, index).join("").length, message: "Missing opening code fence." };
    }

    index++;
    let content = "";

    while (index < lines.length) {
        const current = lineText(lines[index]);

        if (/^[ \t]*```[ \t]*$/.test(current)) {
            content = content.replace(/(?:\r\n|\r|\n)$/, "");
            return { content, nextIndex: index + 1 };
        }

        content += lines[index++];
    }

    throw { agentParseError: true, index: baseIndex + lines.join("").length, message: "Missing closing code fence." };
}

function parseSection(value, baseIndex = 0) {
    const lines = splitLines(value);
    const offsets = [0];
    for (const line of lines) offsets.push(offsets.at(-1) + line.length);
    const result = [];
    let unknownStart = null;

    function flushUnknown(end) {
        if (unknownStart === null) return;
        const raw = value.slice(offsets[unknownStart], offsets[end]);
        if (raw.trim()) result.push({ type: "unknown", value: raw, sourceStart: baseIndex + offsets[unknownStart], sourceEnd: baseIndex + offsets[end] });
        unknownStart = null;
    }

    for (let i = 0; i < lines.length;) {
        const header = getToolHeader(lineText(lines[i]));
        if (!header) {
            if (unknownStart === null) unknownStart = i;
            i++;
            continue;
        }

        flushUnknown(i);
        const start = i++;
        const args = parseArgs(header.rawArgs);
        if (header.type === "section" && !args.title && !args.name) {
            args.title = header.rawArgs.trim().replace(/^(['"])(.*)\1$/, "$2");
        }

        const module = { type: header.type, args, value: header.rawArgs };
        if (["write", "replace", "overwrite-lines", "pwsh"].includes(header.type)) {
            const block = parseFence(lines, i, baseIndex);
            i = block.nextIndex;
            if (header.type === "replace") {
                const next = parseFence(lines, i, baseIndex);
                i = next.nextIndex;
                module.oldContent = block.content;
                module.newContent = next.content;
                delete module.value;
            } else if (header.type === "overwrite-lines" && args.expectedRange === "true") {
                const next = parseFence(lines, i, baseIndex);
                i = next.nextIndex;
                module.expectedContent = block.content;
                module.value = next.content;
            } else {
                module.value = block.content;
                if (header.type === "write") module.validCodeBlock = true;
            }
        }

        module.sourceStart = baseIndex + offsets[start];
        module.sourceEnd = baseIndex + offsets[i - 1] + lineText(lines[i - 1]).length;
        result.push(module);
    }

    flushUnknown(lines.length);
    return result;
}

function parse(input) {
    if (typeof input !== "string") return { ok: false, error: "Invalid input.", line: 1, column: 1 };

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

    const modules = [];
    const before = input.slice(0, contentStart);
    const inside = input.slice(contentStart, end.index);
    const after = input.slice(end.index);

    if (before.length) modules.push({ type: "text", value: before, sourceStart: 0, sourceEnd: contentStart });

    try {
        modules.push(...parseSection(inside, contentStart));
    } catch (error) {
        if (error.agentParseError) return fail(error.index, error.message);
        throw error;
    }

    if (after.length) modules.push({ type: "text", value: after, sourceStart: end.index, sourceEnd: input.length });

    return { ok: true, modules, cleanedInput: input };
}

function run({ input, cwd, appVersion, appStartedAt, onOutput, onExit }) {
    return textProcessor.run({ input, cwd, tools, appVersion, appStartedAt, onOutput, onExit });
}

module.exports = { parse, run, stop: textProcessor.stop };


