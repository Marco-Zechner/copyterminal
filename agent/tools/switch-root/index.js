const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args, context = {}) {
    const requested = args?.path;
    const call = toolCall("switch-root", `"${String(requested ?? "")}"`);

    try {
        context.checkpoint?.();
        context.signal?.throwIfAborted();

        if (typeof context.resolveRootSwitch !== "function") {
            throw new Error("Root switching authorization is unavailable.");
        }

        const nextRoot = context.resolveRootSwitch(requested);

        context.checkpoint?.();
        context.signal?.throwIfAborted();

        // Propose the validated transition. The execution engine owns
        // publication of the new root and its associated lifecycle event.
        return {
            ...success(undefined, undefined, {
                prefix: `${call}Previous root: ${context.cwd}\r\nNew root: ${nextRoot}\r\n`
            }),
            nextRoot
        };
    } catch (error) {
        const message = `Root switch failed. Current root: ${context.cwd}. Requested: ${String(requested)}. ${error.message}`;

        return failure(message, undefined, undefined, {
            prefix: `${call}[Root error] ${message}\r\n`
        });
    }
}

module.exports = { run };