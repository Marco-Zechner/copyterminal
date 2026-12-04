const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");
const { createProcessTool } = require("../process-tool");
const { validateBashExec } = require("../../../shell/bash-exec-preflight");

const processTool = createProcessTool("exec");
let activeLinux = null;

async function runLinux(command, context, header) {
    if (activeLinux) return failure("An exec tool is already running.");

    if (context.signal?.aborted) {
        return failure("exec was cancelled before starting.");
    }

    const record = {
        phase: "preflight",
        controller: new AbortController()
    };

    activeLinux = record;

    const abort = () => record.controller.abort();

    context.signal?.addEventListener("abort", abort, { once: true });

    if (context.signal?.aborted) abort();

    try {
        try {
            await validateBashExec(command, {
                signal: record.controller.signal
            });

            if (record.controller.signal.aborted) {
                throw new Error("exec was cancelled before starting.");
            }
        } catch (error) {
            context.onOutput?.(header, { kind: "structural" });
            context.onOutput?.("[exec exit 1]\r\n", { kind: "structural" });

            return failure(error.message, undefined, 1);
        }

        record.phase = "process";

        return await processTool.run(command, context, header);
    } finally {
        context.signal?.removeEventListener("abort", abort);

        if (activeLinux === record) activeLinux = null;
    }
}

function run(command, context) {
    if (typeof command !== "string" || !command.trim()) {
        return failure("Exec requires a command.");
    }

    if (/[\r\n]/.test(command)) {
        return failure("Exec requires exactly one physical command line. Use pwsh for multiline scripts on Windows or bash on Linux.");
    }

    const header = toolCall("exec", command);

    return process.platform === "linux"
        ? runLinux(command, context, header)
        : processTool.run(command, context, header);
}

function stop() {
    if (activeLinux?.phase === "preflight") {
        activeLinux.controller.abort();
        return success();
    }

    return processTool.stop();
}

module.exports = { run, stop };