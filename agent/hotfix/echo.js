const { ensureNewline } = require("../tools/text-utils");
const { success } = require("../tools/tool-result");
const { checkpointFor, toolFailure } = require("./tool-utils");

function run(value, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();

        if (typeof value !== "string") {
            throw new Error("Echo requires text.");
        }

        let text = value.trim();

        if ((text.startsWith('"') && text.endsWith('"')) ||
            (text.startsWith("'") && text.endsWith("'"))) {
            text = text.slice(1, -1);
        }

        checkpoint();

        return success(ensureNewline(text));
    } catch (error) {
        return toolFailure("echo", error);
    }
}

module.exports = { run };