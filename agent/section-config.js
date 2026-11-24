const DEFAULT_SECTION_CONFIG = Object.freeze({
    title: "",
    maxOutputChars: null,
    maxLineLength: null,
    truncateDirection: "end",
    timeout: null,
    combineLines: false,
    error: "stop"
});

function parseInteger(name, value, minimum) {
    if (typeof value !== "number" &&
        (typeof value !== "string" || !/^\d+$/.test(value))) {
        throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
    }

    const number = Number(value);

    if (!Number.isSafeInteger(number) || number < minimum) {
        throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
    }

    return number;
}

function parseBoolean(name, value) {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;

    throw new Error(`${name} must be true or false.`);
}

function parseChoice(name, value, choices) {
    if (!choices.includes(value)) {
        throw new Error(`${name} must be one of: ${choices.join(", ")}.`);
    }

    return value;
}

function normalizeSectionConfig(args = {}) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("Section arguments must be an object.");
    }

    const unsupported = Object.keys(args).filter(key => !Object.hasOwn(DEFAULT_SECTION_CONFIG, key));

    if (unsupported.length) {
        throw new Error(`Unsupported section argument: ${unsupported.join(", ")}.`);
    }

    const config = { ...DEFAULT_SECTION_CONFIG };

    if (Object.hasOwn(args, "title")) {
        if (typeof args.title !== "string") throw new Error("Section title must be text.");

        config.title = args.title.trim();
    }

    if (Object.hasOwn(args, "maxOutputChars")) {
        config.maxOutputChars = parseInteger("maxOutputChars", args.maxOutputChars, 0);
    }

    if (Object.hasOwn(args, "maxLineLength")) {
        config.maxLineLength = parseInteger("maxLineLength", args.maxLineLength, 1);
    }

    if (Object.hasOwn(args, "timeout")) {
        config.timeout = parseInteger("timeout", args.timeout, 1);
    }

    if (Object.hasOwn(args, "truncateDirection")) {
        config.truncateDirection = parseChoice("truncateDirection", args.truncateDirection, ["start", "end"]);
    }

    if (Object.hasOwn(args, "combineLines")) {
        config.combineLines = parseBoolean("combineLines", args.combineLines);
    }

    if (Object.hasOwn(args, "error")) {
        config.error = parseChoice("error", args.error, ["stop", "skip-section", "continue-next-tool"]);
    }

    return Object.freeze(config);
}

module.exports = { DEFAULT_SECTION_CONFIG, normalizeSectionConfig };