const fs = require("node:fs");
const path = require("node:path");
const { resolveFile } = require("../file-utils");

function run(args, context) {
    const file = resolveFile(args.path, context.cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, args.content, "utf8");

    return `[write] Written ${args.path} (${args.content.length} chars)\r\n`;
}

module.exports = { run };

