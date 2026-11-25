const fs = require("node:fs");
const {
    resolveFile, readRawSnapshot, decodeSnapshot,
    verifyExpectedHash, validateExpectedHash, assertUnchanged, toolCall
} = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args = {}, context = {}) {
    const call = toolCall("delete", `path="${args.path}"${args["has-lines"] !== undefined ? ` has-lines=${args["has-lines"]}` : ""}${args.expectedHash !== undefined ? ` expectedHash=${args.expectedHash}` : ""}`);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        validateExpectedHash(args.expectedHash);

        const file = resolveFile(args.path, context.cwd);
        const original = readRawSnapshot(file);

        verifyExpectedHash(original, args.expectedHash);

        if (args["has-lines"] !== undefined) {
            const expected = Number(args["has-lines"]);

            if (!Number.isSafeInteger(expected) || expected < 0) {
                throw new Error("Invalid has-lines value.");
            }

            const actual = decodeSnapshot(original).lines.length;

            if (actual !== expected) {
                throw new Error(`Delete check failed: expected ${expected} lines, found ${actual}.`);
            }
        }

        checkpoint();

        const current = assertUnchanged(file, original);
        verifyExpectedHash(current, args.expectedHash);

        checkpoint();

        fs.unlinkSync(file);

        return success(undefined, undefined, {
            prefix: `${call}[delete] Deleted ${args.path}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[delete error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };