const { resolveFile, readTextSnapshot, describeTextSnapshot, toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");

function run(args = {}, context = {}) {
    const call = toolCall("read", `path="${args.path}"${args.start !== undefined ? ` start=${args.start}` : ""}${args.lines !== undefined ? ` lines=${args.lines}` : ""}`);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        const file = resolveFile(args.path, context.cwd);

        const start = args.start === undefined ? 0 : Number(args.start);
        const count = args.lines === undefined ? undefined : Number(args.lines);

        if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid start line.");
        if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) throw new Error("Invalid line count.");

        const snapshot = readTextSnapshot(file);

        checkpoint();

        const selected = snapshot.lines.slice(start, count === undefined ? undefined : start + count);

        const metadata = describeTextSnapshot(snapshot);
        const content = selected.length ? selected.join("\r\n") + "\r\n" : "";

        checkpoint();

        return success(content, undefined, {
            prefix: `${call}${metadata}Content (start=${start}, lines=${selected.length}):\r\n`
        });
    } catch (error) {
        return failure(error, undefined, undefined, {
            prefix: `${call}[read error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };