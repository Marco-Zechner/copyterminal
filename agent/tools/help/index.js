const fs = require("node:fs");
const path = require("node:path");

const { toolCall } = require("../file-utils");
const { success, failure } = require("../tool-result");
const { toolNames, topicNames, documentation } = require("../registry");
const { isReservedToolId } = require("../../../extensions/tool-names");

function create({ dynamicDocumentation = new Map() } = {}) {
    if (!(dynamicDocumentation instanceof Map)) {
        throw new TypeError("Dynamic documentation must be supplied as a Map.");
    }

    // Copy the explicit selection so changes to the caller's Map cannot
    // alter the Help registry of an already-created execution service.
    const selected = new Map();

    for (const [name, content] of dynamicDocumentation) {
        if (typeof name !== "string" || name.length > 64
            || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) || isReservedToolId(name)) {
            throw new Error(`Invalid or reserved dynamic documentation name: ${String(name)}`);
        }

        if (typeof content !== "string" || !content.trim()) {
            throw new Error(`Missing dynamic documentation content: ${name}`);
        }

        selected.set(name, content);
    }

    const availableNames = [...toolNames, ...[...selected.keys()].sort()];

    function listDocumentation() {
        return [
            `Available tools: ${availableNames.join(", ")}`,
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

            if (typeof name !== "string" || (!Object.hasOwn(documentation, name) && !selected.has(name))) {
                throw new Error("Unknown documentation name. Use a registered tool or documentation topic.");
            }

            call = toolCall("help", `tool=${JSON.stringify(name)}`);

            // Built-in paths come exclusively from the application registry.
            // Dynamic documentation has already been read into the selected
            // registry snapshot. Neither lookup accepts arbitrary file paths.
            const content = Object.hasOwn(documentation, name)
                ? fs.readFileSync(path.join(__dirname, "..", documentation[name]), "utf8")
                : selected.get(name);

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

    return Object.freeze({ run });
}

module.exports = Object.freeze({ ...create(), create });