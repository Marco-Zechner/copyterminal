const fs = require("node:fs");
const { EXTENSION_KINDS } = require("./config");
const { buildExtensionCatalog } = require("./catalog");
const { describeReminderCandidate } = require("./reminder-service");

function assertKind(kind) {
    if (!EXTENSION_KINDS.includes(kind)) {
        throw new Error(`Unknown extension kind: ${kind}`);
    }
}

function createExtensionActions({ config, chooseDirectory, assertCanChange = () => {}, buildCatalog = buildExtensionCatalog, provisionDefaults }) {
    let changing = false;

    async function load() {
        const settings = config.load();

        const results = await Promise.all(EXTENSION_KINDS.map(async kind => [
            kind, await buildCatalog(kind, settings.roots[kind])
        ]));

        const current = config.load();

        // Another application instance may have changed the configuration
        // while the catalogs were being constructed.
        if (EXTENSION_KINDS.some(kind =>
            current.roots[kind] !== settings.roots[kind]
            || current.overrides[kind] !== settings.overrides[kind])) {
            throw new Error("Extension locations changed during discovery. Refresh and try again.");
        }

        const catalogs = Object.freeze(Object.fromEntries(results));
        let policy = null;
        try {
            const observed = config.reminderPolicy.load();
            policy = Object.freeze({ enabled: observed.enabled, disabledIds: observed.disabledIds });
        } catch {
            // A damaged reminder policy must not prevent tool management
            // or directory selection. Evaluation also fails closed.
        }
        const reminderMenu = Object.freeze({
            policy,
            entries: Object.freeze(catalogs.reminders.entries.map(describeReminderCandidate))
        });

        return Object.freeze({ settings, catalogs, reminderMenu });
    }

    async function withChange(kind, operation) {
        assertKind(kind);

        if (changing) {
            throw new Error("Another extension location operation is in progress.");
        }

        assertCanChange();
        changing = true;

        try {
            return await operation();
        } finally {
            changing = false;
        }
    }

    async function chooseRoot(kind) {
        return withChange(kind, async () => {
            const settings = config.load();
            const directory = await chooseDirectory(kind, settings.roots[kind]);

            if (directory === null) {
                return Object.freeze({
                    cancelled: true,
                    settings: config.load()
                });
            }

            // Application state may have changed while the native picker
            // was open.
            assertCanChange();

            return Object.freeze({
                cancelled: false,
                settings: config.save({ [kind]: directory })
            });
        });
    }

    async function resetRoot(kind) {
        return withChange(kind, () => Object.freeze({
            settings: config.save({ [kind]: null })
        }));
    }

    async function createRoot(kind) {
        return withChange(kind, () => {
            const settings = config.load();
            const directory = settings.roots[kind];

            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

            const info = fs.lstatSync(directory);

            if (!info.isDirectory() || info.isSymbolicLink()) {
                throw new Error("Extension storage must be an ordinary directory.");
            }

            return Object.freeze({ settings: config.load() });
        });
    }

    async function setReminderPolicy(request) {
        if (!request || typeof request !== "object" || Array.isArray(request)
            || typeof request.enabled !== "boolean"
            || Object.keys(request).some(key => !["id", "enabled"].includes(key))
            || !Object.hasOwn(request, "enabled")) {
            throw new Error("Invalid reminder setting request.");
        }

        return withChange("reminders", async () => {
            if (Object.hasOwn(request, "id")) {
                const settings = config.load();
                const catalog = await buildCatalog("reminders", settings.roots.reminders);
                assertCanChange();
                const current = config.load();
                if (current.roots.reminders !== settings.roots.reminders
                    || current.overrides.reminders !== settings.overrides.reminders) {
                    throw new Error("Reminders location changed. Refresh and retry.");
                }
                const matches = catalog.entries.filter(entry => entry.manifest?.id === request.id);
                if (!catalog.complete || matches.length !== 1
                    || describeReminderCandidate(matches[0]).status !== "definition-ready") {
                    throw new Error("Reminder is not uniquely definition-ready.");
                }
                config.reminderPolicy.setReminderEnabled(request.id, request.enabled);
            } else {
                config.reminderPolicy.setGlobalEnabled(request.enabled);
            }
            return { reminderPolicyChanged: true };
        });
    }

    async function restoreDefaults(kind) {
        if (!["skills", "reminders"].includes(kind)) {
            throw new Error("Defaults can only be restored for Skills or Reminders.");
        }

        return withChange(kind, async () => {
            if (typeof provisionDefaults !== "function") {
                throw new Error("Default extension provisioning is unavailable.");
            }

            return { defaultProvisioning: await provisionDefaults({ restore: true, kind }, { checkpoint: assertCanChange }) };
        });
    }

    return Object.freeze({ load, chooseRoot, resetRoot, createRoot, setReminderPolicy, restoreDefaults });
}

function registerExtensionIpc(ipcMain, actions, { toolMenu, authorizeSender, onRegistryChanged = () => {} } = {}) {
    if (!toolMenu || !["load", "review", "enable", "disable"].every(name =>
        typeof toolMenu[name] === "function") || typeof authorizeSender !== "function") {
        throw new Error("Extension IPC requires tool management and window authorization.");
    }

    let activeOwner = null;
    let selectionOwner = null;

    function ownerIdentity(owner) {
        return owner.frame ?? owner;
    }

    async function load() {
        selectionOwner = null;

        const result = await actions.load();
        const tools = await toolMenu.load();

        if (["tools", "skills"].some(kind => result.settings.roots[kind] !== tools.roots[kind]
            || (tools.complete && result.catalogs[kind].canonicalRoot !== tools.canonicalRoots[kind]))) {
            throw new Error("Tool location changed during Menu refresh. Refresh and retry.");
        }

        selectionOwner = ownerIdentity(activeOwner);

        return { ...result, toolMenu: tools };
    }

    async function changeLocation(operation, kind) {
        selectionOwner = null;

        const result = await operation(kind);

        if (["tools", "skills"].includes(kind) && result.cancelled !== true) {
            try {
                await toolMenu.load();
            } catch (error) {
                throw new Error(`Tool location operation completed, but trust refresh failed: ${error.message}`);
            }
        }

        return result;
    }

    async function manageTool(operation, selectionId) {
        if (selectionOwner === null || selectionOwner !== ownerIdentity(activeOwner)) {
            throw new Error("Tool selection belongs to an outdated or different window. Refresh extensions.");
        }

        selectionOwner = null;

        return operation(selectionId);
    }

    const handlers = {
        "extensions:load": load,
        "extensions:choose-root": kind => changeLocation(actions.chooseRoot, kind),
        "extensions:reset-root": kind => changeLocation(actions.resetRoot, kind),
        "extensions:create-root": kind => changeLocation(actions.createRoot, kind),
        "extensions:review-tool": id => manageTool(toolMenu.review, id),
        "extensions:enable-tool": id => manageTool(toolMenu.enable, id),
        "extensions:disable-tool": id => manageTool(toolMenu.disable, id),
        "extensions:set-reminder-policy": request => actions.setReminderPolicy(request),
        "extensions:restore-defaults": kind => changeLocation(actions.restoreDefaults, kind)
    };

    for (const [channel, action] of Object.entries(handlers)) {
        ipcMain.handle(channel, async (event, argument) => {
            if (activeOwner) {
                return { ok: false, error: "Another extension management operation is in progress." };
            }

            try {
                const owner = authorizeSender(event);

                if (!owner) throw new Error("Extension management requires an authorized window.");

                activeOwner = owner;

                try {
                    return { ok: true, ...(await action(argument)) };
                } finally {
                    activeOwner = null;
                    onRegistryChanged();
                }
            } catch (error) {
                return { ok: false, error: error.message };
            }
        });
    }

    return Object.freeze({
        isBusy: () => activeOwner !== null,
        getOwner: () => activeOwner
    });
}

module.exports = {
    createExtensionActions,
    registerExtensionIpc
};