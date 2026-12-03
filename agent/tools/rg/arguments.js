const ARGUMENT_NAMES = Object.freeze([
    "path", "pattern", "context", "globs",
    "caseSensitive", "fixedStrings", "hidden", "noIgnore"
]);

const MAX_CONTEXT = 1000;

function readRequiredText(args, name) {
    if (!Object.hasOwn(args, name) || typeof args[name] !== "string" ||
        !args[name].length || /[\r\n\0]/.test(args[name])) {
        throw new Error(`rg requires a nonempty, single-line ${name} argument.`);
    }

    return args[name];
}

function readBoolean(args, name, fallback) {
    if (!Object.hasOwn(args, name)) return fallback;

    const value = args[name];

    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;

    throw new Error(`rg ${name} must be true or false.`);
}

function readContext(args) {
    if (!Object.hasOwn(args, "context")) return 0;

    const value = args.context;

    if (typeof value !== "number" &&
        (typeof value !== "string" || !/^\d+$/.test(value))) {
        throw new Error(`rg context must be an integer from 0 to ${MAX_CONTEXT}.`);
    }

    const number = Number(value);

    if (!Number.isSafeInteger(number) || number < 0 || number > MAX_CONTEXT) {
        throw new Error(`rg context must be an integer from 0 to ${MAX_CONTEXT}.`);
    }

    return number;
}

function readGlobs(args) {
    if (!Object.hasOwn(args, "globs")) return [];

    let values;

    try {
        if (typeof args.globs !== "string") throw new Error("Expected JSON text.");

        values = JSON.parse(args.globs);
    } catch {
        throw new Error("rg globs must be a JSON array of nonempty strings.");
    }

    if (!Array.isArray(values) || values.some(value =>
        typeof value !== "string" || !value.length || /[\r\n\0]/.test(value))) {
        throw new Error("rg globs must be a JSON array of nonempty single-line strings.");
    }

    return values;
}

function normalizeRgArgs(args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("rg arguments must be an object.");
    }

    for (const name of Object.keys(args)) {
        if (!ARGUMENT_NAMES.includes(name)) {
            throw new Error(`Unknown rg argument: ${name}.`);
        }
    }

    const path = readRequiredText(args, "path");
    const pattern = readRequiredText(args, "pattern");

    if (!path.trim()) {
        throw new Error("rg requires an explicit filesystem path.");
    }

    if (path.trim() === "-") {
        throw new Error("rg does not accept stdin as a search path. Use pwsh for intentional stdin searches.");
    }

    return Object.freeze({
        path,
        pattern,
        context: readContext(args),
        globs: Object.freeze(readGlobs(args)),
        caseSensitive: readBoolean(args, "caseSensitive", true),
        fixedStrings: readBoolean(args, "fixedStrings", false),
        hidden: readBoolean(args, "hidden", false),
        noIgnore: readBoolean(args, "noIgnore", false)
    });
}

// The execution backend must resolve and validate the filesystem path
// before constructing the native argument vector.
function buildRgArguments(options, resolvedPath) {
    if (typeof resolvedPath !== "string" || !resolvedPath.trim() ||
        resolvedPath.trim() === "-" || /[\r\n\0]/.test(resolvedPath)) {
        throw new Error("rg requires a validated filesystem search path.");
    }

    const args = [
        "--no-config",
        "--color=never",
        "--line-number",
        "--with-filename",
        "--no-heading",
        options.caseSensitive ? "--case-sensitive" : "--ignore-case",
        `--context=${options.context}`
    ];

    if (options.fixedStrings) args.push("--fixed-strings");
    if (options.hidden) args.push("--hidden");
    if (options.noIgnore) args.push("--no-ignore");

    for (const glob of options.globs) {
        args.push(`--glob=${glob}`);
    }

    args.push(`--regexp=${options.pattern}`, "--", resolvedPath);

    return args;
}

module.exports = {
    ARGUMENT_NAMES, MAX_CONTEXT, normalizeRgArgs, buildRgArguments
};