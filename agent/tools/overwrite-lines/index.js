const fs = require("node:fs");
const { resolveFile, toolCall } = require("../file-utils");
const { success } = require("../tool-result");

function run(args, context) {
    const call = toolCall("overwrite-lines", `path="${args.path}" start=${args.start} endExclude=${args.endExclude}${args.startsWith !== undefined ? ` startsWith="${args.startsWith}"` : ""}`);

    try {
        if (!args.path) throw new Error("Missing path argument.");

        const start = Number(args.start);
        const endExclude = Number(args.endExclude);

        if (!Number.isInteger(start) || start < 0) throw new Error("start must be a non-negative integer.");
        if (!Number.isInteger(endExclude) || endExclude < start) throw new Error("endExclude must be an integer greater than or equal to start.");

        const file = resolveFile(args.path, context.cwd);
        if (!fs.existsSync(file)) throw new Error(`File not found: ${args.path}`);

        const original = fs.readFileSync(file, "utf8");
        const eol = original.includes("\r\n") ? "\r\n" : original.includes("\r") ? "\r" : "\n";
        const hadFinalNewline = /(?:\r\n|\r|\n)$/.test(original);

        let lines = original.length ? original.split(/\r\n|\r|\n/) : [];

        if (hadFinalNewline) lines.pop();

        if (start > lines.length) throw new Error(`start ${start} exceeds file length (${lines.length} lines).`);

        if (args.startsWith !== undefined) {
            const existing = lines[start];

            if (existing === undefined || !existing.startsWith(args.startsWith)) {
                throw new Error(`startsWith check failed at line ${start}.`);
            }
        }

        const newLines = args.content.length ? args.content.split(/\r\n|\r|\n/) : [];
        const end = Math.min(endExclude, lines.length);

        lines.splice(start, end - start, ...newLines);

        const updated = lines.join(eol) + (hadFinalNewline ? eol : "");
        fs.writeFileSync(file, updated, "utf8");

        return success(`${call}${end - start} lines replaced with ${newLines.length} lines\r\n`);
    } catch (error) {
        return { ok: false, output: `${call}[overwrite-lines error] ${error.message}\r\n`, error: error.message };
    }
}

module.exports = { run };
