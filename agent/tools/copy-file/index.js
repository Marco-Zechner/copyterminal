const { captureFileReference } = require("../file-reference");
const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");

async function run(args = {}, context = {}) {
    const call = toolCall("copy-file", `path=${JSON.stringify(args?.path ?? "")}`);

    try {
        context.checkpoint?.();
        context.signal?.throwIfAborted();

        if (!args || typeof args !== "object" || Array.isArray(args)
            || Object.keys(args).length !== 1 || typeof args.path !== "string"
            || !args.path.trim()) {
            throw new Error("copy-file requires exactly one nonempty path argument.");
        }

        const fileReference = await captureFileReference(args.path, context);

        context.checkpoint?.();
        context.signal?.throwIfAborted();

        return {
            ...success(
                `[copy-file] Registered ${fileReference.name}\r\n`
                + `File bytes: ${fileReference.size}\r\n`
                + `SHA-256: ${fileReference.sha256}\r\n`,
                undefined, { prefix: call }
            ),
            fileReference
        };
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[copy-file error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };