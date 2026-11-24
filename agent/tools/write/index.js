const fs = require("node:fs");
const path = require("node:path");
const { resolveFile, toolCall } = require("../file-utils");
const { success } = require("../tool-result");

function run(args, context) {
    const overwrite = args.overwrite === true || args.overwrite === "true";
    const call = toolCall("write", `path="${args.path}" overwrite=${overwrite}`);

    try {
        if (!context.validCodeBlock) throw new Error("Missing or invalid code block. Write was not executed.");
        if (!args.path) throw new Error("Missing path argument.");
        if (typeof args.content !== "string") throw new Error("Write content must be text.");

        const file = resolveFile(args.path, context.cwd);
        const exists = fs.existsSync(file);

        if (exists && !overwrite) throw new Error("File already exists. Set overwrite=true to replace it.");

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, args.content, "utf8");

        const lines = args.content.length ? args.content.split(/\r\n|\r|\n/).length : 0;
        const chars = Array.from(args.content).length;

        return success(`${call}${lines} lines - ${chars} char\r\n`);
    } catch (error) {
        return { ok: false, output: `${call}[write error] ${error.message}\r\n`, error: error.message };
    }
}

module.exports = { run };
