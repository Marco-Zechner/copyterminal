const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(_args, context = {}) {
    const call = toolCall("allowed-roots");

    try {
        context.checkpoint?.();
        context.signal?.throwIfAborted();

        if (typeof context.listAllowedRoots !== "function") {
            throw new Error("Allowed roots configuration is unavailable.");
        }

        const { permanent, temporary } = context.listAllowedRoots();

        if (!Array.isArray(permanent) || !Array.isArray(temporary)) {
            throw new Error("Invalid allowed roots configuration.");
        }

        const output = [
            `Current root: ${context.cwd}`,
            "",
            "Permanent allowed roots:",
            ...(permanent.length ? permanent.map(root => `  ${root}`) : ["  (none)"]),
            "",
            "Temporary allowed roots (this instance):",
            ...(temporary.length ? temporary.map(root => `  ${root}`) : ["  (none)"]),
            "",
            "Canonical descendants of allowed roots are permitted.",
            "Unavailable or redirected grants are inactive.",
            "Root authorization is not a filesystem sandbox.",
            ""
        ].join("\r\n");

        context.checkpoint?.();
        context.signal?.throwIfAborted();

        return success(output, undefined, { prefix: call });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[Root error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };