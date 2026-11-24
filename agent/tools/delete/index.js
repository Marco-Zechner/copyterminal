const fs = require("node:fs");
const { resolveFile, readLines, toolCall } = require("../file-utils");
const { success } = require("../tool-result");

function run(args, context) {
    const call = toolCall("delete", `path="${args.path}"${args["has-lines"] !== undefined ? ` has-lines=${args["has-lines"]}` : ""}`);

    try {
        const file = resolveFile(args.path, context.cwd);

        if (!fs.existsSync(file)) throw new Error(`File not found: ${args.path}`);

        if (args["has-lines"] !== undefined) {
            const expected = Number(args["has-lines"]);
            const actual = readLines(file).length;

            if (!Number.isInteger(expected) || expected < 0) throw new Error("Invalid has-lines value.");
            if (actual !== expected) throw new Error(`Delete check failed: expected ${expected} lines, found ${actual}.`);
        }

        fs.unlinkSync(file);
        return success(`${call}[delete] Deleted ${args.path}\r\n`);
    } catch (error) {
        return { ok: false, output: `${call}[delete error] ${error.message}\r\n`, error: error.message };
    }
}

module.exports = { run };
