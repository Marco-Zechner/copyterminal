const {
    resolveFile, readTextSnapshot, normalizeLineEndings, assertEditableText,
    validateExpectedHash, verifyExpectedHash, preserveTextFormat,
    encodeText, atomicWriteFile, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");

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

function run(args = {}, context = {}) {
    const call = toolCall("replace", `path="${args.path}"${args.count !== undefined ? ` count=${args.count}` : ""}${args.expectedHash !== undefined ? ` expectedHash=${args.expectedHash}` : ""}`);

    try {
        validateExpectedHash(args.expectedHash);

        if (typeof args.oldContent !== "string" || typeof args.newContent !== "string") {
            throw new Error("Old and new content must be text.");
        }

        const file = resolveFile(args.path, context.cwd);
        const original = readTextSnapshot(file);

        verifyExpectedHash(original, args.expectedHash);
        assertEditableText(original);

        const oldContent = normalizeLineEndings(args.oldContent, original.eol);
        const newContent = normalizeLineEndings(args.newContent, original.eol);

        const limit = args.count === undefined ? Infinity : Number(args.count);

        if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0)) {
            throw new Error("count must be a non-negative integer.");
        }

        const result = replaceOccurrences(original.text, oldContent, newContent, limit);

        let hash = original.hash;

        if (result.count > 0) {
            result.content = preserveTextFormat(result.content, original);

            hash = atomicWriteFile(file, encodeText(result.content, original), {
                original,
                expectedHash: args.expectedHash,
                signal: context.signal
            });
        }

        return success(`${call}${result.count} replacements - ${result.content.length} chars\r\nSHA-256: ${hash}\r\n`);
    } catch (error) {
        return failure(error, `${call}[replace error] ${error.message}\r\n`);
    }
}

module.exports = { run };