const { toolCall } = require("../file-utils");
const { failure } = require("../tool-result");
const { createProcessTool } = require("../process-tool");

const processTool = createProcessTool("git");

function run(command, context) {
    command = typeof command === "string" ? command.trim() : "";

    const header = toolCall("git", command);

    if (!command) {
        return failure("Missing Git command.", undefined, undefined, {
            prefix: header + "[git error] Missing Git command.\r\n"
        });
    }

    return processTool.run(`git ${command}\r\n`, context, header);
}

module.exports = { run, stop: processTool.stop };