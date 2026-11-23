const fs = require("node:fs");
const path = require("node:path");
const { resolveFile } = require("../file-utils");

function timestamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, "0");
    const ms = String(d.getMilliseconds()).padStart(3, "0");

    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}`;
}

function run(args, context) {
    const overwrite = args.overwrite === true || args.overwrite === "true";
    const call = `${timestamp()} :write \`path="${args.path}" overwrite=${overwrite}\``;

    try {
        if (!context.validCodeBlock) throw new Error("Missing or invalid code block. Write was not executed.");
        if (!args.path) throw new Error("Missing path argument.");

        const file = resolveFile(args.path, context.cwd);
        const exists = fs.existsSync(file);

        if (exists && !overwrite) throw new Error("File already exists. Set overwrite=true to replace it.");

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, args.content, "utf8");

        const lines = args.content.length ? args.content.split(/\r\n|\r|\n/).length : 0;
        const chars = Array.from(args.content).length;

        return `${call}\r\n${lines} lines - ${chars} char\r\n`;
    } catch (error) {
        return `${call}\r\n[write error] ${error.message}\r\n`;
    }
}

module.exports = { run };
