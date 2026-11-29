const { verifyRoot } = require("../../../allowed-roots");
const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args, context = {}) {
    const expected = args?.path;
    const call = toolCall("verify-root", `"${String(expected ?? "")}"`);

    try {
        context.checkpoint?.();
        context.signal?.throwIfAborted();

        const actual = verifyRoot(context.cwd, expected);

        context.checkpoint?.();
        context.signal?.throwIfAborted();

        return success(undefined, undefined, {
            prefix: `${call}Root verified: ${actual}\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[Root error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };