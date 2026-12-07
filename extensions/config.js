const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { withConfigLock } = require("../config-lock");

const EXTENSION_KINDS = Object.freeze(["tools", "skills", "reminders"]);
const CONFIG_VERSION = 1;
const MAX_CONFIG_BYTES = 65536;

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function isAbsolutePath(value) {
    return typeof value === "string" && value.trim().length > 0
        && !value.includes("\0") && path.isAbsolute(value);
}

function emptyOverrides() {
    return Object.fromEntries(EXTENSION_KINDS.map(kind => [kind, null]));
}

function validateOverrides(value, { partial = false } = {}) {
    if (!isRecord(value)) {
        throw new Error("Extension root settings must be an object.");
    }

    const result = {};

    for (const [kind, directory] of Object.entries(value)) {
        if (!EXTENSION_KINDS.includes(kind)) {
            throw new Error(`Unknown extension kind: ${kind}`);
        }

        if (directory !== null && !isAbsolutePath(directory)) {
            throw new Error(`The ${kind} root must be an absolute path or null.`);
        }

        result[kind] = directory;
    }

    if (!partial && EXTENSION_KINDS.some(kind => !Object.hasOwn(result, kind))) {
        throw new Error("Extension root settings are incomplete.");
    }

    return result;
}

function resolveSelectedDirectory(value) {
    if (!isAbsolutePath(value)) {
        throw new Error("Extension storage requires an absolute directory path.");
    }

    let canonical;

    try {
        canonical = fs.realpathSync.native(value);
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new Error(`Extension directory does not exist: ${value}`, { cause: error });
        }

        throw error;
    }

    if (!fs.statSync(canonical).isDirectory()) {
        throw new Error(`Extension storage is not a directory: ${canonical}`);
    }

    return canonical;
}

function createExtensionConfig(sharedDataDirectory) {
    if (!isAbsolutePath(sharedDataDirectory)) {
        throw new Error("Extension configuration requires an absolute shared data directory.");
    }

    const dataDirectory = path.resolve(sharedDataDirectory);
    const file = path.join(dataDirectory, "extension-settings.json");

    const defaults = Object.freeze(Object.fromEntries(EXTENSION_KINDS.map(kind => [
        kind, path.join(dataDirectory, "extensions", kind)
    ])));

    function readExisting() {
        let stat;

        try {
            stat = fs.lstatSync(file);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error("Extension settings must be a regular file.");
        }

        if (stat.size > MAX_CONFIG_BYTES) {
            throw new Error("Extension settings file is too large.");
        }

        const text = fs.readFileSync(file, "utf8");

        if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) {
            throw new Error("Extension settings file is too large.");
        }

        return text;
    }

    function decode(text) {
        if (text === null) return emptyOverrides();

        try {
            const value = JSON.parse(text);

            if (!isRecord(value) || value.version !== CONFIG_VERSION
                || Object.keys(value).length !== 2 || !Object.hasOwn(value, "roots")) {
                throw new Error("Unsupported or malformed extension settings.");
            }

            return validateOverrides(value.roots);
        } catch (error) {
            throw new Error(`Invalid extension-settings.json: ${error.message}`, { cause: error });
        }
    }

    function snapshot(overrides) {
        const roots = Object.fromEntries(EXTENSION_KINDS.map(kind => [
            kind, overrides[kind] ?? defaults[kind]
        ]));

        return Object.freeze({
            version: CONFIG_VERSION,
            defaults,
            roots: Object.freeze(roots),
            overrides: Object.freeze({ ...overrides })
        });
    }

    function load() {
        return snapshot(decode(readExisting()));
    }

    function saveUnlocked(patch) {
        const original = readExisting();
        const overrides = { ...decode(original), ...patch };

        const text = JSON.stringify({
            version: CONFIG_VERSION,
            roots: overrides
        }, null, 4) + "\n";

        if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) {
            throw new Error("Extension settings file is too large.");
        }

        if (text === original) return snapshot(overrides);

        const temporary = path.join(dataDirectory, `.extension-settings.${randomUUID()}.tmp`);

        try {
            fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx", mode: 0o600 });

            if (readExisting() !== original) {
                throw new Error("Extension settings changed during saving. Try again.");
            }

            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }

        return snapshot(overrides);
    }

    function save(patch) {
        const validated = validateOverrides(patch, { partial: true });

        if (Object.keys(validated).length === 0) return load();

        for (const kind of Object.keys(validated)) {
            if (validated[kind] !== null) {
                validated[kind] = resolveSelectedDirectory(validated[kind]);
            }
        }

        fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });

        return withConfigLock(file, () => saveUnlocked(validated));
    }

    const reminderPolicy = require("./reminder-policy").createReminderPolicy(dataDirectory);
    return Object.freeze({ load, save, reminderPolicy });
}

module.exports = {
    EXTENSION_KINDS,
    CONFIG_VERSION,
    MAX_CONFIG_BYTES,
    createExtensionConfig
};