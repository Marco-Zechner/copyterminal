const { toolCall, ensureNewline } = require("../file-utils");

function run(args) {
    let value = args.trim();

    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
    }

    return toolCall("echo", args) + ensureNewline(value);
}

module.exports = { run };
