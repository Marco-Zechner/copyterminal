const { verifyDirectory, inspectRegularFile } = require("./file-reader");

const TOOL_RUNTIME = "node";
const TOOL_PLATFORMS = Object.freeze(["win32", "linux"]);
const ARGUMENT_TYPES = Object.freeze(["string", "integer", "boolean"]);
const PAYLOAD_TYPES = Object.freeze(["none", "text"]);

const MAX_ARGUMENTS = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_ENTRYPOINT_LENGTH = 128;

const DEFINITION_FIELDS = Object.freeze([
    "description", "runtime", "entrypoint", "platforms", "arguments", "payload"
]);

const ARGUMENT_FIELDS = Object.freeze([
    "name", "type", "description", "required", "default"
]);

const FORBIDDEN_NAMES = new Set(["__proto__", "prototype", "constructor"]);

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function checkFields(value, allowed, required, label) {
    if (!isRecord(value)) {
        throw new Error(`${label} must be an object.`);
    }

    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
            throw new Error(`Unknown ${label} field: ${key}`);
        }
    }

    for (const key of required) {
        if (!Object.hasOwn(value, key)) {
            throw new Error(`Missing ${label} field: ${key}`);
        }
    }
}

function validateDescription(value, label) {
    if (typeof value !== "string" || !value.trim() || value.includes("\0")
        || value.length > MAX_DESCRIPTION_LENGTH) {
        throw new Error(`${label} must be nonempty text of at most ${MAX_DESCRIPTION_LENGTH} characters.`);
    }

    return value;
}

function validateEntrypoint(value) {
    if (typeof value !== "string" || value.length > MAX_ENTRYPOINT_LENGTH
        || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:js|cjs)$/.test(value)
        || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value)) {
        throw new Error("Tool entrypoint must be a portable .js or .cjs filename in the tool directory.");
    }

    return value;
}

function validatePlatforms(value) {
    if (!Array.isArray(value) || !value.length || value.length > TOOL_PLATFORMS.length
        || value.some(platform => !TOOL_PLATFORMS.includes(platform))
        || new Set(value).size !== value.length) {
        throw new Error("Tool platforms must contain unique supported platform names.");
    }

    return Object.freeze([...value]);
}

function validateTypedValue(type, value, label) {
    const valid = type === "string" ? typeof value === "string" && !value.includes("\0")
        : type === "boolean" ? typeof value === "boolean"
        : type === "integer" ? Number.isSafeInteger(value)
        : false;

    if (!valid) {
        throw new Error(`${label} must be a valid ${type}.`);
    }

    return value;
}

function validateArgument(argument, names) {
    checkFields(argument, ARGUMENT_FIELDS, ["name", "type"], "argument");

    const { name, type } = argument;

    if (typeof name !== "string" || name.length > 64
        || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) || FORBIDDEN_NAMES.has(name)) {
        throw new Error("Invalid tool argument name.");
    }

    if (names.has(name)) {
        throw new Error(`Duplicate tool argument name: ${name}`);
    }

    names.add(name);

    if (!ARGUMENT_TYPES.includes(type)) {
        throw new Error(`Unsupported argument type for ${name}: ${type}`);
    }

    const required = Object.hasOwn(argument, "required") ? argument.required : false;

    if (typeof required !== "boolean") {
        throw new Error(`Argument ${name} required flag must be boolean.`);
    }

    const result = { name, type, required };

    if (Object.hasOwn(argument, "description")) {
        result.description = validateDescription(argument.description, `Argument ${name} description`);
    }

    if (Object.hasOwn(argument, "default")) {
        if (required) {
            throw new Error(`Required argument ${name} cannot have a default.`);
        }

        result.default = validateTypedValue(type, argument.default, `Default for ${name}`);
    }

    return Object.freeze(result);
}

function validateToolDefinition(definition) {
    checkFields(definition, DEFINITION_FIELDS, DEFINITION_FIELDS, "tool definition");

    const description = validateDescription(definition.description, "Tool description");

    if (definition.runtime !== TOOL_RUNTIME) {
        throw new Error(`Unsupported tool runtime: ${definition.runtime}`);
    }

    const entrypoint = validateEntrypoint(definition.entrypoint);
    const platforms = validatePlatforms(definition.platforms);

    if (!Array.isArray(definition.arguments) || definition.arguments.length > MAX_ARGUMENTS) {
        throw new Error(`Tool arguments must be an array of at most ${MAX_ARGUMENTS} definitions.`);
    }

    const names = new Set();
    const args = definition.arguments.map(argument => validateArgument(argument, names));

    if (!PAYLOAD_TYPES.includes(definition.payload)) {
        throw new Error("Tool payload must be none or text.");
    }

    return Object.freeze({
        description,
        runtime: TOOL_RUNTIME,
        entrypoint,
        platforms,
        arguments: Object.freeze(args),
        payload: definition.payload
    });
}

function parseArgumentValue(type, value, name) {
    if (typeof value !== "string") {
        throw new Error(`Argument ${name} must be supplied as raw text.`);
    }

    switch (type) {
        case "string":
            return validateTypedValue(type, value, `Argument ${name}`);

        case "boolean":
            if (value === "true") return true;
            if (value === "false") return false;
            throw new Error(`Argument ${name} must be true or false.`);

        case "integer":
            if (!/^-?(?:0|[1-9][0-9]*)$/.test(value)) {
                throw new Error(`Argument ${name} must be a decimal integer.`);
            }

            return validateTypedValue(type, Number(value), `Argument ${name}`);

        default:
            throw new Error(`Unsupported argument type: ${type}`);
    }
}

function normalizeToolInvocation(definition, rawArgs, payload) {
    const schema = validateToolDefinition(definition);

    if (!isRecord(rawArgs)) {
        throw new Error("Tool invocation arguments must be an object.");
    }

    const names = new Set(schema.arguments.map(argument => argument.name));

    for (const name of Object.keys(rawArgs)) {
        if (!names.has(name)) {
            throw new Error(`Unknown tool argument: ${name}`);
        }
    }

    const args = {};

    for (const argument of schema.arguments) {
        const { name, type, required } = argument;

        if (Object.hasOwn(rawArgs, name)) {
            args[name] = parseArgumentValue(type, rawArgs[name], name);
        } else if (required) {
            throw new Error(`Missing required tool argument: ${name}`);
        } else if (Object.hasOwn(argument, "default")) {
            args[name] = argument.default;
        }
    }

    if (schema.payload === "none" && payload !== undefined) {
        throw new Error("This tool does not accept a fenced payload.");
    }

    if (schema.payload === "text" && typeof payload !== "string") {
        throw new Error("This tool requires one fenced text payload.");
    }

    return Object.freeze({
        args: Object.freeze(args),
        payload: schema.payload === "text" ? payload : null
    });
}

async function inspectToolDefinition(entry) {
    if (!isRecord(entry) || entry.kind !== "tools" || entry.status !== "metadata-ready"
        || entry.manifest?.kind !== "tools" || entry.identity !== `tools:${entry.manifest.id}`) {
        throw new Error("Expected a metadata-ready tool catalog entry.");
    }

    const definition = validateToolDefinition(entry.manifest.definition);

    await verifyDirectory(entry.directory);
    await inspectRegularFile(entry.directory, definition.entrypoint);
    await verifyDirectory(entry.directory);

    return definition;
}

module.exports = {
    TOOL_RUNTIME,
    TOOL_PLATFORMS,
    ARGUMENT_TYPES,
    PAYLOAD_TYPES,
    MAX_ARGUMENTS,
    validateToolDefinition,
    normalizeToolInvocation,
    inspectToolDefinition
};