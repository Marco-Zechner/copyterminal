const {
    resolveFile, inspectFilePath, readTextSnapshot, verifyExpectedHash,
    validateExpectedHash, preserveTextFormat, encodeText, atomicWriteFile,
    splitTextLines, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args = {}, context = {}) {
    const overwrite = args.overwrite === true || args.overwrite === "true";

    const call = toolCall("write", `path="${args.path}" overwrite=${overwrite}${args.expectedHash !== undefined ? ` expectedHash=${args.expectedHash}` : ""}`);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        if (!context.validCodeBlock) throw new Error("Missing or invalid code block. Write was not executed.");
        if (typeof args.content !== "string") throw new Error("Write content must be text.");

        if (args.overwrite !== undefined && ![true, false, "true", "false"].includes(args.overwrite)) {
            throw new Error("overwrite must be true or false.");
        }

        validateExpectedHash(args.expectedHash);

        const file = resolveFile(args.path, context.cwd);
        const exists = inspectFilePath(file);

        if (exists && !overwrite) {
            throw new Error("File already exists. Set overwrite=true to replace it.");
        }

        if (args.expectedHash !== undefined && (!exists || !overwrite)) {
            throw new Error("expectedHash requires overwriting an existing file.");
        }

        const original = exists ? readTextSnapshot(file) : null;

        checkpoint();

        verifyExpectedHash(original, args.expectedHash);

        const text = original ? preserveTextFormat(args.content, original) : args.content;
        const bytes = encodeText(text, original ?? {});

        const lines = splitTextLines(text).length;
        const chars = Array.from(text).length;

        checkpoint();

        const hash = atomicWriteFile(file, bytes, {
            original,
            expectedHash: args.expectedHash,
            signal: context.signal,
            checkpoint
        });

        return success(undefined, undefined, {
            prefix: `${call}${lines} lines - ${chars} char\r\nSHA-256: ${hash}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[write error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };