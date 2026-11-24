const assert = require("node:assert/strict");
const { validateToolResult } = require("../agent/tools/tool-result");

function runOutput(tool, args, context) {
    const result = validateToolResult(tool.run(args, context));

    assert.equal(result.ok, true, result.error);
    assert.equal(typeof result.output, "string");

    return result.output;
}

module.exports = { runOutput };