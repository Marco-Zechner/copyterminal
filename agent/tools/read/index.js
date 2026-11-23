const fs = require("node:fs");
const { resolveFile, readLines } = require("../file-utils");

function run(args, context) {
    const file = resolveFile(args.path, context.cwd);

    if (!fs.existsSync(file)) throw new Error(`File not found: ${args.path}`);

    const content = fs.readFileSync(file, "utf8");

    if (args.start === undefined && args.lines === undefined) return content;

    const lines = readLines(file);
    const start = args.start === undefined ? 0 : Number(args.start);
    const count = args.lines === undefined ? lines.length : Number(args.lines);

    if (!Number.isInteger(start) || start < 0) throw new Error("Invalid start line.");
    if (!Number.isInteger(count) || count < 0) throw new Error("Invalid line count.");

    return lines.slice(start, start + count).join("\r\n");
}

module.exports = { run };

