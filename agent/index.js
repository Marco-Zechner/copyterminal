const textProcessor = require("./modules/text/processor");

const tools = {
    echo: require("./tools/echo"),
    write: require("./tools/write"),
    read: require("./tools/read"),
    delete: require("./tools/delete")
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
    const match = line.match(/^:([a-zA-Z][\w-]*)(?:[ \t]+`([^`]*)`)?[ \t]*$/);
    if (!match || !Object.hasOwn(tools, match[1].toLowerCase())) return null;

    return { type: match[1].toLowerCase(), rawArgs: match[2] ?? "" };
}

function stripCodeFence(content) {
    const match = content.match(/^(?:[ \t]*\r?\n)*[ \t]*```[^\r\n]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*(?:\r?\n)?$/);

    return match ? match[1] : content;
}

function parseSection(value) {
    const lines = value.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(x => x.length > 0) ?? [];
    const result = [];
    let unknown = "";

    function flushUnknown() {
        if (unknown.length) {
            result.push({ type: "unknown", value: unknown });
            unknown = "";
        }
    }

    for (let i = 0; i < lines.length;) {
        const line = lines[i].replace(/(?:\r\n|\r|\n)$/, "");
        const header = getToolHeader(line);

        if (!header) {
            unknown += lines[i++];
            continue;
        }

        flushUnknown();
        i++;

        if (header.type === "write") {
            let content = "";

            while (i < lines.length) {
                const nextLine = lines[i].replace(/(?:\r\n|\r|\n)$/, "");
                if (getToolHeader(nextLine)) break;
                content += lines[i++];
            }

            result.push({
                type: "write",
                args: parseArgs(header.rawArgs),
                value: stripCodeFence(content)
            });
        } else {
            const args = parseArgs(header.rawArgs);

            result.push({
                type: header.type,
                args,
                value: header.type === "echo" ? header.rawArgs : header.rawArgs
            });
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
    modules.push(...parseSection(inside));
    if (after.length) modules.push({ type: "text", value: after });

    return { ok: true, modules };
}

function run({ input, cwd, onOutput, onExit }) {
    return textProcessor.run({ input, cwd, tools, onOutput, onExit });
}

module.exports = { parse, run, stop: textProcessor.stop };

