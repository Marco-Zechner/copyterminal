const { toolCall, ensureNewline } = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args) {
    if (typeof args !== "string") return failure("Echo requires text.");

    let value = args.trim();

    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
    }

    return success(ensureNewline(value), undefined, {
        prefix: toolCall("echo", args)
    });
}

module.exports = { run };