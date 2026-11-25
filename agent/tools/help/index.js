const fs = require("node:fs");
const path = require("node:path");

const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");
const { toolNames, topicNames, documentation } = require("../registry");

function listDocumentation() {
    return [
        `Available tools: ${toolNames.join(", ")}`,
        `Documentation-only topics: ${topicNames.join(", ")}`,
        "",
        'Retrieve a tool: ~~:help tool="read"',
        'Retrieve directive documentation: ~~:help tool="section"',
        'Retrieve output decoding rules: ~~:help tool="compression"',
        ""
    ].join("\r\n");
}

function run(args = {}, context = {}) {
    let call = toolCall("help");

    try {
        const checkpoint = () => {
            context.checkpoint?.();
            context.signal?.throwIfAborted();
        };

        checkpoint();

        if (!args || typeof args !== "object" || Array.isArray(args)) {
            throw new Error("Help arguments must be an object.");
        }

        const unsupported = Object.keys(args).filter(key => key !== "tool");

        if (unsupported.length) {
            throw new Error(`Unknown Help argument: ${unsupported.join(", ")}.`);
        }

        if (!Object.hasOwn(args, "tool")) {
            return success(listDocumentation(), undefined, { prefix: call });
        }

        const name = args.tool;

        if (typeof name !== "string" || !Object.hasOwn(documentation, name)) {
            throw new Error("Unknown documentation name. Use a registered tool or documentation topic.");
        }

        call = toolCall("help", `tool=${JSON.stringify(name)}`);

        // The path comes exclusively from the fixed application registry.
        // Neither the requested name nor the selected project root can
        // introduce an arbitrary filesystem path.
        const file = path.join(__dirname, "..", documentation[name]);
        const content = fs.readFileSync(file, "utf8");

        checkpoint();

        return success(content, undefined, {
            prefix: call,
            suffix: /[\r\n]$/.test(content) ? "" : "\r\n"
        });
    } catch (error) {
        return failure(error, listDocumentation(), undefined, {
            prefix: `${call}[help error] ${error.message}\r\n`
        });
    }
}

module.exports = { run };