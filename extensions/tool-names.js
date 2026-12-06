const { toolNames, topicNames } = require("../agent/tools/registry");

// Public names owned by built-in tools and documentation topics.
const RESERVED_TOOL_IDS = Object.freeze([...new Set([...toolNames, ...topicNames])].sort());

// Internal names must not become executable module types.
const INTERNAL_TOOL_IDS = Object.freeze([
    "text", "unknown", "constructor", "prototype"
]);

const reserved = new Set([...RESERVED_TOOL_IDS, ...INTERNAL_TOOL_IDS]);

function isReservedToolId(name) {
    return reserved.has(name);
}

module.exports = { RESERVED_TOOL_IDS, INTERNAL_TOOL_IDS, isReservedToolId };