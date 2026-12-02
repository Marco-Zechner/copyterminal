const { success } = require("../tools/tool-result");
const { describeDocumentSnapshot } = require("./document");
const {
    assertArguments, checkpointFor, integerArgument,
    toolFailure
} = require("./tool-utils");

const ARGUMENTS = ["path", "start", "lines"];

function run(args = {}, snapshot, context = {}) {
    const checkpoint = checkpointFor(context);

    try {
        checkpoint();
        assertArguments(args, ARGUMENTS);

        const start = integerArgument(args.start, "start", 0);
        const count = integerArgument(args.lines, "lines", undefined);

        const selected = snapshot.lines.slice(start, count === undefined ? undefined : start + count);
        const content = selected.length ? selected.join("\r\n") + "\r\n" : "";

        checkpoint();

        return success(content, undefined, {
            prefix: `${describeDocumentSnapshot(snapshot)}Content (start=${start}, lines=${selected.length}):\r\n`
        });
    } catch (error) {
        return toolFailure("read", error);
    }
}

module.exports = { run };