const fs = require("node:fs");
const { resolveFile, toolCall } = require("../file-utils");
const { success } = require("../tool-result");

function normalize(value, eol) {
    return value.replace(/\r\n|\r|\n/g, eol);
}

function replaceOccurrences(source, search, replacement, limit) {
    if (!search.length) throw new Error("Old content cannot be empty.");

    let result = "";
    let position = 0;
    let count = 0;

    while (count < limit) {
        const found = source.indexOf(search, position);
        if (found === -1) break;

        result += source.slice(position, found) + replacement;
        position = found + search.length;
        count++;
    }

    return { content: result + source.slice(position), count };
}

function run(args, context) {
    const call = toolCall("replace", `path="${args.path}"${args.count !== undefined ? ` count=${args.count}` : ""}`);

    try {
        if (!args.path) throw new Error("Missing path argument.");

        const file = resolveFile(args.path, context.cwd);
        if (!fs.existsSync(file)) throw new Error(`File not found: ${args.path}`);

        const original = fs.readFileSync(file, "utf8");
        const eol = original.includes("\r\n") ? "\r\n" : "\n";

        const oldContent = normalize(args.oldContent, eol);
        const newContent = normalize(args.newContent, eol);

        const limit = args.count === undefined ? Infinity : Number(args.count);

        if (limit !== Infinity && (!Number.isInteger(limit) || limit < 0)) {
            throw new Error("count must be a non-negative integer.");
        }

        const result = replaceOccurrences(original, oldContent, newContent, limit);

        if (result.count > 0) fs.writeFileSync(file, result.content, "utf8");

        return success(`${call}${result.count} replacements - ${result.content.length} chars\r\n`);
    } catch (error) {
        return { ok: false, output: `${call}[replace error] ${error.message}\r\n`, error: error.message };
    }
}

module.exports = { run };
