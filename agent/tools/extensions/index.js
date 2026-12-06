const { createExtensionManagementTool } = require("../../../extensions/management");
const { failure } = require("../tool-result");
const { toolCall } = require("../file-utils");

function create(config) {
    if (config) {
        return createExtensionManagementTool({ config });
    }

    return Object.freeze({
        run() {
            return failure("Extension management is unavailable in this execution environment.", undefined, undefined, {
                prefix: `${toolCall("extensions")}[extensions error] Extension management is unavailable in this execution environment.\r\n`
            });
        }
    });
}

module.exports = Object.freeze({ create, ...create() });