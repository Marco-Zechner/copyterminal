const { toolCall } = require("../file-utils");
const { failure } = require("../tool-result");
const { createProcessTool } = require("../process-tool");

const processTool = createProcessTool("exec");

function run(command, context) {
    if (typeof command !== "string" || !command.trim()) {
        return failure("Exec requires a PowerShell command.");
    }

    if (/[\r\n]/.test(command)) {
        return failure("Exec requires exactly one physical command line. Use pwsh for multiline scripts.");
    }

    return processTool.run(command, context, toolCall("exec", command));
}

module.exports = { run, stop: processTool.stop };