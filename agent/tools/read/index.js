const fs = require("node:fs");
const { resolveFile, readLines, toolCall, ensureNewline } = require("../file-utils");
const { success } = require("../tool-result");

function run(args, context) {
    const call = toolCall("read", `path="${args.path}"${args.start !== undefined ? ` start=${args.start}` : ""}${args.lines !== undefined ? ` lines=${args.lines}` : ""}`);

    try {
        const file = resolveFile(args.path, context.cwd);

        if (!fs.existsSync(file)) throw new Error(`File not found: ${args.path}`);

        const start = args.start === undefined ? 0 : Number(args.start);
        const count = args.lines === undefined ? undefined : Number(args.lines);

        if (!Number.isInteger(start) || start < 0) throw new Error("Invalid start line.");
        if (count !== undefined && (!Number.isInteger(count) || count < 0)) throw new Error("Invalid line count.");

        const lines = readLines(file);
        const content = lines.slice(start, count === undefined ? undefined : start + count).join("\r\n");

        return success(call + (content.length ? ensureNewline(content) : ""));
    } catch (error) {
        return { ok: false, output: `${call}[read error] ${error.message}\r\n`, error: error.message };
    }
}

module.exports = { run };
