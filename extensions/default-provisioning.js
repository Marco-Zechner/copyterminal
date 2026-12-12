const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");

const { acquireConfigLock } = require("../config-lock");
const { buildExtensionCatalog } = require("./catalog");
const { readVerifiedFile, verifyDirectory } = require("./file-reader");
const { validateManifest } = require("./metadata");
const { validateReminderDefinition } = require("./reminder-definition");

const STATE_VERSION = 1;
const MAX_STATE_BYTES = 64 * 1024;
const MAX_CONSIDERED = 512;

const KINDS = Object.freeze(["skills", "reminders"]);

const APPLICATION_ROOT = path.resolve(__dirname, "..");

function resource(kind, id, relativeSource) {
    return Object.freeze({
        kind, id,
        directory: path.join(APPLICATION_ROOT, relativeSource)
    });
}

// The application explicitly selects every default. Do not discover
// arbitrary executable bundles from the shipped resource directories.
const DEFAULT_EXTENSIONS = Object.freeze([
    resource("skills", "tool-creation", "bundled-extensions/skills/tool-creation"),
    resource("skills", "extension-authoring", "bundled-extensions/skills/extension-authoring"),
    resource("reminders", "prefer-guarded-file-tools", "examples/reminders/prefer-guarded-file-tools"),
    resource("reminders", "recover-before-retrying", "bundled-extensions/reminders/recover-before-retrying")
]);

const DOCUMENT_LIMITS = Object.freeze({
    skills: Object.freeze({
        "LOD2.md": 2 * 1024,
        "LOD1.md": 16 * 1024,
        "LOD0.md": 256 * 1024
    }),
    reminders: Object.freeze({ "reminder.md": 8 * 1024 })
});

function lstatIfPresent(location) {
    try {
        return fs.lstatSync(location);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

function assertOrdinaryDirectory(directory) {
    const stat = fs.lstatSync(directory);

    if (!stat.isDirectory() || stat.isSymbolicLink()
        || path.relative(directory, fs.realpathSync.native(directory)) !== "") {
        throw new Error("Default extension provisioning requires an ordinary, non-redirected directory.");
    }
}

function ensureOrdinaryDirectory(directory) {
    if (!lstatIfPresent(directory)) {
        const parent = path.dirname(directory);

        if (parent === directory) throw new Error("Application data volume is unavailable.");

        ensureOrdinaryDirectory(parent);

        try {
            fs.mkdirSync(directory, { mode: 0o700 });
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }
    }

    assertOrdinaryDirectory(directory);
}

function containsPath(parent, child) {
    const relative = path.relative(parent, child);

    return relative === "" || (relative !== ".."
        && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function overlaps(first, second) {
    return containsPath(first, second) || containsPath(second, first);
}

function decodeState(text) {
    if (text === null) return new Set();

    const value = JSON.parse(text);

    if (!value || typeof value !== "object" || Array.isArray(value)
        || Object.keys(value).length !== 2
        || value.version !== STATE_VERSION
        || !Array.isArray(value.considered)
        || value.considered.length > MAX_CONSIDERED
        || !value.considered.every(key => typeof key === "string"
            && key.length <= 74
            && /^(?:skills|reminders):[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(key))
        || new Set(value.considered).size !== value.considered.length) {
        throw new Error("Unsupported or malformed default extension provisioning state.");
    }

    return new Set(value.considered);
}

function readState(file) {
    const stat = lstatIfPresent(file);

    if (stat === null) return null;

    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_STATE_BYTES) {
        throw new Error("Default extension provisioning state must be a bounded regular file.");
    }

    const text = fs.readFileSync(file, "utf8");

    if (Buffer.byteLength(text, "utf8") > MAX_STATE_BYTES) {
        throw new Error("Default extension provisioning state exceeds its byte limit.");
    }

    return text;
}

function encodeState(considered) {
    const text = JSON.stringify({
        version: STATE_VERSION,
        considered: [...considered].sort()
    }, null, 2) + "\n";

    if (considered.size > MAX_CONSIDERED
        || Buffer.byteLength(text, "utf8") > MAX_STATE_BYTES) {
        throw new Error("Default extension provisioning state exceeds its limits.");
    }

    return text;
}

async function loadResource(entry) {
    await verifyDirectory(entry.directory);

    const files = [];

    function decodeDocument(bytes) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

        if (!text.trim() || text.includes("\0")) {
            throw new Error("Shipped extension document is empty or invalid.");
        }

        return text;
    }

    for (const [filename, limit] of Object.entries(DOCUMENT_LIMITS[entry.kind])) {
        const bytes = await readVerifiedFile(entry.directory, filename, limit);

        decodeDocument(bytes);
        files.push({ filename, bytes });
    }

    const manifestBytes = await readVerifiedFile(entry.directory, "extension.json", 64 * 1024);
    const manifest = validateManifest(JSON.parse(decodeDocument(manifestBytes)), entry.kind);

    if (manifest.id !== entry.id) {
        throw new Error("Shipped extension identity differs from its provisioning declaration.");
    }

    if (entry.kind === "reminders") {
        validateReminderDefinition(manifest.definition);
    }

    // Only the explicit declarative documents are installed. Never copy
    // associated tools, executable files or arbitrary source-directory contents.
    // Publish the manifest last so discovery cannot observe a valid manifest
    // before its required documents have been created.
    files.push({ filename: "extension.json", bytes: manifestBytes });

    return files;
}

function createDefaultProvisioner({ sharedDataDirectory, config }) {
    if (typeof sharedDataDirectory !== "string"
        || !path.isAbsolute(sharedDataDirectory)
        || sharedDataDirectory.includes("\0")
        || typeof config?.load !== "function") {
        throw new Error("Default extension provisioning requires application-owned configuration.");
    }

    const data = path.resolve(sharedDataDirectory);
    const stateFile = path.join(data, "default-extensions.json");
    const settingsFile = path.join(data, "extension-settings.json");
    const extensionDirectory = path.join(data, "extensions");

    async function provision({ restore = false, kind } = {}, { checkpoint = () => {} } = {}) {
        if (typeof restore !== "boolean" || (kind !== undefined && !KINDS.includes(kind))) {
            throw new Error("Invalid default extension provisioning request.");
        }

        checkpoint();
        ensureOrdinaryDirectory(data);

        // Hold both locks throughout asynchronous discovery. Ordinary root
        // changes use settingsFile; other provisioning instances use stateFile.
        const releaseState = acquireConfigLock(stateFile);

        try {
            const releaseSettings = acquireConfigLock(settingsFile);

            try {
                const settings = config.load();
                let original = readState(stateFile);
                let considered = decodeState(original);
                const entries = [];

                function record(entry, status, message) {
                    entries.push(Object.freeze({
                        kind: entry.kind,
                        id: entry.id,
                        status,
                        ...(message ? { message } : {})
                    }));
                }

                function remember(entry) {
                    const key = `${entry.kind}:${entry.id}`;

                    if (considered.has(key)) return;

                    const next = new Set(considered);
                    next.add(key);

                    const text = encodeState(next);
                    const temporary = path.join(data, `.default-extensions.${randomUUID()}.tmp`);

                    assertOrdinaryDirectory(data);

                    try {
                        fs.writeFileSync(temporary, text, {
                            encoding: "utf8", flag: "wx", mode: 0o600
                        });

                        if (readState(stateFile) !== original) {
                            throw new Error("Default extension provisioning state changed during saving.");
                        }

                        fs.renameSync(temporary, stateFile);
                    } finally {
                        fs.rmSync(temporary, { force: true });
                    }

                    original = text;
                    considered = next;
                }

                function assertCurrentRoot(selectedKind, root) {
                    checkpoint();
                    const current = config.load();

                    if (current.overrides[selectedKind] !== null
                        || current.roots[selectedKind] !== root
                        || current.defaults[selectedKind] !== root) {
                        throw new Error("Default extension location changed during provisioning.");
                    }

                    for (const override of Object.values(current.overrides)) {
                        if (override !== null && overlaps(root, override)) {
                            throw new Error("Default extension location overlaps a custom extension root.");
                        }
                    }
                }

                for (const selectedKind of KINDS) {
                    if (kind !== undefined && kind !== selectedKind) continue;

                    const pending = [];

                    for (const entry of DEFAULT_EXTENSIONS.filter(item => item.kind === selectedKind)) {
                        if (!restore && considered.has(`${entry.kind}:${entry.id}`)) {
                            record(entry, "already-considered");
                        } else {
                            pending.push(entry);
                        }
                    }

                    if (!pending.length) continue;

                    if (settings.overrides[selectedKind] !== null) {
                        for (const entry of pending) record(entry, "custom-root");
                        continue;
                    }

                    const root = path.join(extensionDirectory, selectedKind);
                    let catalog;

                    try {
                        assertCurrentRoot(selectedKind, root);

                        if (lstatIfPresent(extensionDirectory)) {
                            assertOrdinaryDirectory(extensionDirectory);
                        }

                        if (lstatIfPresent(root)) assertOrdinaryDirectory(root);

                        catalog = await buildExtensionCatalog(selectedKind, root);

                        if (!catalog.complete) {
                            throw new Error("Extension discovery is incomplete.");
                        }

                        assertCurrentRoot(selectedKind, root);
                    } catch (error) {
                        for (const entry of pending) record(entry, "deferred", error.message);
                        continue;
                    }

                    // Common metadata validation deliberately withholds a
                    // manifest identity for invalid bundles. Do not assume
                    // that such a catalog is free of conflicting identities.
                    const unknownIdentity = catalog.entries.some(entry => !entry.manifest?.id);

                    for (const entry of pending) {
                        const destination = path.join(root, entry.id);

                        try {
                            assertCurrentRoot(selectedKind, root);

                            const existing = catalog.entries.some(candidate =>
                                candidate.manifest?.id === entry.id);

                            if (existing || lstatIfPresent(destination)) {
                                remember(entry);
                                record(entry, existing ? "existing-identity" : "occupied");
                                continue;
                            }

                            if (unknownIdentity) {
                                record(entry, "deferred", "An invalid bundle has an unresolved identity.");
                                continue;
                            }

                            const files = await loadResource(entry);

                            assertCurrentRoot(selectedKind, root);
                            ensureOrdinaryDirectory(root);

                            if (lstatIfPresent(destination)) {
                                remember(entry);
                                record(entry, "occupied");
                                continue;
                            }

                            // Persist the decision before creating the bundle.
                            // Interrupted publication is intentionally not
                            // automatically retried or repaired on startup.
                            remember(entry);

                            try {
                                fs.mkdirSync(destination, { mode: 0o700 });
                            } catch (error) {
                                if (error.code === "EEXIST") {
                                    record(entry, "occupied");
                                    continue;
                                }

                                throw error;
                            }

                            for (const { filename, bytes } of files) {
                                assertOrdinaryDirectory(destination);

                                fs.writeFileSync(path.join(destination, filename), bytes, {
                                    flag: "wx", mode: 0o600
                                });
                            }

                            record(entry, "installed");
                        } catch (error) {
                            // Never recursively delete a retained directory:
                            // another process or the user may have changed it.
                            record(entry, "failed", error.message);
                        }
                    }
                }

                return Object.freeze({ entries: Object.freeze(entries) });
            } finally {
                releaseSettings();
            }
        } finally {
            releaseState();
        }
    }

    return Object.freeze({ provision });
}

module.exports = {
    createDefaultProvisioner,
    DEFAULT_EXTENSIONS
};