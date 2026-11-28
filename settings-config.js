const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { withConfigLock } = require("./config-lock");
const { defaults, validatePatch, normalize } = require("./ui/menu-settings");

const SETTINGS_FILE = path.join(__dirname, "menu-settings.json");
const MAX_SETTINGS_BYTES = 65536;

function createSettingsConfig(file = SETTINGS_FILE) {
    file = path.resolve(file);

    function readExisting() {
        let stat;

        try {
            stat = fs.lstatSync(file);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error("Menu settings must be a regular file.");
        }

        if (stat.size > MAX_SETTINGS_BYTES) {
            throw new Error("Menu settings file is too large.");
        }

        return fs.readFileSync(file, "utf8");
    }

    function decode(text) {
        if (text === null) return { ...defaults };

        try {
            return normalize(JSON.parse(text));
        } catch (error) {
            throw new Error(`Invalid menu-settings.json: ${error.message}`);
        }
    }

    function load() {
        return decode(readExisting());
    }

    function saveUnlocked(patch) {
        const validated = validatePatch(patch);
        const original = readExisting();

        // Never silently overwrite malformed configuration.
        const settings = { ...decode(original), ...validated };
        const text = JSON.stringify(settings, null, 4) + "\n";

        if (text === original) return settings;

        const temporary = path.join(path.dirname(file),
            `.${path.basename(file)}.${randomUUID()}.tmp`);

        try {
            fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx" });

            if (readExisting() !== original) {
                throw new Error("Menu settings changed during saving. Try again.");
            }

            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }

        return settings;
    }

    function save(patch) {
        return withConfigLock(file, () => saveUnlocked(patch));
    }

    return { load, save };
}

module.exports = { SETTINGS_FILE, createSettingsConfig };