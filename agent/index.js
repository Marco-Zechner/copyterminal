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

function parseSection(value, baseIndex = 0) {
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

        const toolOffset = lines.slice(0, i).join("").length;
        flushUnknown();
        i++;

        const args = parseArgs(header.rawArgs);

        if (header.type === "write") {
            while (i < lines.length && /^[ \t]*(?:\r\n|\r|\n)$/.test(lines[i])) i++;

            const opening = lines[i]?.replace(/(?:\r\n|\r|\n)$/, "");

            if (!opening || !/^[ \t]*```[^\r\n]*$/.test(opening)) {
                throw {
                    agentParseError: true,
                    index: baseIndex + toolOffset,
                    message: "Invalid write tool: missing opening code fence."
                };
            }

            i++;
            let content = "";
            let closed = false;

            while (i < lines.length) {
                const current = lines[i].replace(/(?:\r\n|\r|\n)$/, "");

                if (/^[ \t]*```[ \t]*$/.test(current)) {
                    closed = true;
                    i++;
                    break;
                }

                content += lines[i++];
            }

            if (!closed) {
                throw {
                    agentParseError: true,
                    index: baseIndex + toolOffset,
                    message: "Invalid write tool: missing closing code fence."
                };
            }

            // Remove only the line ending belonging to the closing fence.
            content = content.replace(/(?:\r\n|\r|\n)$/, "");

            result.push({
                type: "write",
                args,
                value: content,
                validCodeBlock: closed
            });

            continue;
        }

        result.push({
            type: header.type,
            args,
            value: header.rawArgs
        });
    }

    flushUnknown();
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
    try {
        modules.push(...parseSection(inside, contentStart));
    } catch (error) {
        if (error.agentParseError) return fail(error.index, error.message);
        throw error;
    }
    if (after.length) modules.push({ type: "text", value: after });

    return { ok: true, modules };
}

function run({ input, cwd, onOutput, onExit }) {
    return textProcessor.run({ input, cwd, tools, onOutput, onExit });
}

module.exports = { parse, run, stop: textProcessor.stop };

