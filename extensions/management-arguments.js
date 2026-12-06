const path = require("node:path");

const ACTIONS = Object.freeze(["list", "create-tool", "validate-tool", "list-skills", "search-skills", "get-skill"]);

const ACTION_ARGUMENTS = Object.freeze({
    list: Object.freeze(["action"]),
    "create-tool": Object.freeze(["action", "id", "expectedRoot"]),
    "validate-tool": Object.freeze(["action", "id"]),
    "list-skills": Object.freeze(["action", "offset", "limit"]),
    "search-skills": Object.freeze(["action", "query", "offset", "limit"]),
    "get-skill": Object.freeze(["action", "id", "lod"])
});

function normalizeArguments(args) {
    if (!args || typeof args !== "object"
        || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) {
        throw new Error("Extension management arguments must be an object.");
    }

    const action = Object.hasOwn(args, "action") ? args.action : "list";

    if (!ACTIONS.includes(action)) {
        throw new Error(`Unknown extension management action: ${String(action)}`);
    }

    const allowed = ACTION_ARGUMENTS[action];

    for (const key of Object.keys(args)) {
        if (!allowed.includes(key)) {
            throw new Error(`Unknown argument for extension action ${action}: ${key}`);
        }
    }

    if (allowed.includes("id")) {
        if (!Object.hasOwn(args, "id") || typeof args.id !== "string"
            || args.id.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(args.id)) {
            throw new Error(action === "get-skill" ? "Expected a portable lowercase skill ID." : "Expected a portable lowercase tool ID.");
        }
    }

    if (action === "create-tool") {
        if (!Object.hasOwn(args, "expectedRoot") || typeof args.expectedRoot !== "string"
            || !args.expectedRoot.length || args.expectedRoot.includes("\0")
            || !path.isAbsolute(args.expectedRoot)) {
            throw new Error("Tool creation requires the expected configured absolute Tools root.");
        }
    }

    const normalized = { ...args, action };

    function integer(name, minimum, maximum, required = false) {
        if (!Object.hasOwn(args, name)) {
            if (required) throw new Error(`Missing required skill argument: ${name}`);
            return;
        }
        const raw = args[name];
        const value = typeof raw === "string" && /^(?:0|[1-9][0-9]*)$/.test(raw) ? Number(raw) : raw;
        if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
            throw new Error(`Invalid skill argument ${name}: expected an integer from ${minimum} to ${maximum}.`);
        }
        normalized[name] = value;
    }

    if (action === "get-skill") integer("lod", 0, 2, true);
    if (action === "list-skills" || action === "search-skills") {
        integer("offset", 0, Number.MAX_SAFE_INTEGER);
        integer("limit", 1, 50);
    }
    if (action === "search-skills" && (typeof args.query !== "string"
        || !args.query.trim() || args.query.length > 256 || args.query.includes("\0") || /[\r\n]/.test(args.query))) {
        throw new Error("Expected a nonempty single-line skill search query of at most 256 characters.");
    }

    return Object.freeze(normalized);
}

module.exports = { ACTIONS, ACTION_ARGUMENTS, normalizeArguments };