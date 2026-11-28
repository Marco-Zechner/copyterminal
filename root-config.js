const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

function resolveDirectory(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error("Root folder must be a non-empty path.");
    }

    const resolved = path.resolve(value.trim());
    let canonical;

    try {
        canonical = fs.realpathSync.native(resolved);
    } catch (error) {
        if (error.code === "ENOENT") throw new Error(`Root folder does not exist: ${resolved}`, { cause: error });
        throw error;
    }

    if (!fs.statSync(canonical).isDirectory()) {
        throw new Error(`Root folder is not a directory: ${canonical}`);
    }

    return canonical;
}

function createRootConfig(settingsPath, options = {}) {
    settingsPath = path.resolve(settingsPath);

    function fallbackRoot() {
        try {
            return resolveDirectory(options.homeDirectory || os.homedir());
        } catch {
            return process.cwd();
        }
    }

    function readSaved() {
        if (!fs.existsSync(settingsPath)) {
            return { root: null, warning: null };
        }

        try {
            const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));

            if (settings?.version !== 1 || typeof settings.root !== "string" || !settings.root.trim()) {
                throw new Error("Unsupported or malformed root settings.");
            }

            return { root: settings.root, warning: null };
        } catch (error) {
            return {
                root: null,
                warning: `Saved root settings could not be read: ${error.message}`
            };
        }
    }

    function load(startupRoot) {
        let startupWarning = null;

        if (typeof startupRoot === "string" && startupRoot.trim()) {
            try {
                return {
                    path: resolveDirectory(startupRoot),
                    source: "command-line",
                    warning: null
                };
            } catch (error) {
                startupWarning = `Startup root is unavailable: ${error.message}`;
            }
        }

        const saved = readSaved();

        if (saved.root) {
            try {
                return {
                    path: resolveDirectory(saved.root),
                    source: "saved",
                    warning: startupWarning
                };
            } catch (error) {
                saved.warning = `Saved root folder is unavailable: ${error.message}`;
            }
        }

        const warnings = [startupWarning, saved.warning].filter(Boolean);

        return {
            path: fallbackRoot(),
            source: "default",
            warning: warnings.length ? warnings.join(" ") : null
        };
    }

    function save(value) {
        const root = resolveDirectory(value);

        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });

        const temporaryPath = `${settingsPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        const contents = JSON.stringify({ version: 1, root }, null, 2) + "\n";

        try {
            fs.writeFileSync(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
            fs.renameSync(temporaryPath, settingsPath);
        } catch (error) {
            try {
                fs.rmSync(temporaryPath, { force: true });
            } catch {}

            throw error;
        }

        return root;
    }

    return Object.freeze({ load, save });
}

module.exports = { createRootConfig, resolveDirectory };