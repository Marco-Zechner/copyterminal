const { toolCall } = require("../file-utils");
const { failure } = require("../tool-result");
const { createProcessTool } = require("../process-tool");

const processTool = createProcessTool("pwsh");

function run(args, context) {
    const script = args?.script;

    if (typeof script !== "string") return failure("PowerShell requires a script.");

    const header = toolCall("pwsh") + `${script.split(/\r\n|\r|\n/).length} lines - ${script.length} char\r\n`;

    return processTool.run(script, context, header);
}

module.exports = { run, stop: processTool.stop };