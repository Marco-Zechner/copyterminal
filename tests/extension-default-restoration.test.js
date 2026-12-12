const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createApplicationExtensionManagement } = require("../extensions/application-management");
const { createExtensionConfig } = require("../extensions/config");
const { createDefaultProvisioner } = require("../extensions/default-provisioning");

const CHANNEL = "extensions:restore-defaults";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-restore-defaults-"));
    const base = fs.realpathSync.native(temporary);
    const data = path.join(base, "data");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const handlers = new Map();
    const frame = {};
    const owner = {
        frame,
        window: {
            isDestroyed: () => false,
            webContents: { mainFrame: frame, isDestroyed: () => false }
        }
    };

    let idle = true;
    let notifications = 0;
    let authorizationChecks = 0;
    let onCheck = () => {};

    const management = createApplicationExtensionManagement({
        sharedDataDirectory: data,
        ipcMain: {
            handle(channel, handler) {
                assert.equal(handlers.has(channel), false);
                handlers.set(channel, handler);
            }
        },
        authorizeSender: event => event?.owner === owner ? owner : null,
        assertIdle() {
            authorizationChecks++;
            onCheck(authorizationChecks);
            if (!idle) throw new Error("Application is busy.");
        },
        async showOpenDialog() { throw new Error("Unexpected picker."); },
        async showMessageBox() { throw new Error("Unexpected approval dialog."); },
        async copyText() { throw new Error("Unexpected clipboard operation."); },
        onRegistryChanged() { notifications++; }
    });

    function invoke(kind, authorized = true) {
        assert.ok(handlers.has(CHANNEL));
        return handlers.get(CHANNEL)({ owner: authorized ? owner : null }, kind);
    }

    return {
        base, data, management, owner, handlers, invoke,
        roots: management.config.load().roots,
        setIdle(value) { idle = value; },
        setCheck(callback) { onCheck = callback; },
        notifications: () => notifications
    };
}

function status(result, id) {
    assert.equal(result.ok, true, result.error);
    const entry = result.defaultProvisioning.entries.find(entry => entry.id === id);
    assert.ok(entry, `Missing restoration outcome for ${id}`);
    return entry.status;
}

test("Restoration IPC is window-authorized, requires idle state and rejects arbitrary kinds", async t => {
    const f = fixture(t);

    const denied = await f.invoke("skills", false);
    assert.equal(denied.ok, false);

    f.setIdle(false);

    const busy = await f.invoke("skills");
    assert.equal(busy.ok, false);
    assert.match(busy.error, /Application is busy/);

    f.setIdle(true);

    for (const kind of ["tools", "../skills", null, undefined, { kind: "skills" }]) {
        const invalid = await f.invoke(kind);
        assert.equal(invalid.ok, false);
    }

    assert.equal(fs.existsSync(f.roots.skills), false);
    assert.equal(fs.existsSync(f.roots.reminders), false);
    assert.equal(f.management.isBusy(), false);
});

test("Restoration IPC installs only the selected declarative kind and refreshes discovery", async t => {
    const f = fixture(t);
    const result = await f.invoke("skills");

    assert.equal(status(result, "tool-creation"), "installed");
    assert.equal(status(result, "extension-authoring"), "installed");
    assert.equal(result.defaultProvisioning.entries.length, 2);
    assert.equal(fs.existsSync(f.roots.reminders), false);
    assert.equal(fs.existsSync(f.roots.tools), false);
    assert.ok(f.notifications() > 0);

    const catalog = await f.handlers.get("extensions:load")({ owner: f.owner });

    assert.equal(catalog.ok, true, catalog.error);
    assert.equal(catalog.catalogs.skills.entries.length, 2);
    assert.ok(catalog.catalogs.skills.entries.every(entry => entry.status === "metadata-ready"));
    assert.deepEqual(catalog.toolMenu.rows, []);
    assert.equal(f.management.isBusy(), false);

    const reminders = await f.invoke("reminders");

    assert.equal(status(reminders, "prefer-guarded-file-tools"), "installed");
    assert.equal(status(reminders, "recover-before-retrying"), "installed");
    assert.equal(reminders.defaultProvisioning.entries.length, 2);
});

test("Startup and explicit restoration share one lifecycle without replacing customized files", async t => {
    const f = fixture(t);

    await f.management.provisionDefaults();

    const document = path.join(f.roots.skills, "tool-creation", "LOD1.md");
    const missing = path.join(f.roots.skills, "extension-authoring");

    fs.appendFileSync(document, "\nUser customization.");
    const original = fs.readFileSync(document);
    fs.rmSync(missing, { recursive: true });

    await f.management.provisionDefaults();
    assert.equal(fs.existsSync(missing), false);

    const report = await f.invoke("skills");

    assert.equal(status(report, "tool-creation"), "existing-identity");
    assert.equal(status(report, "extension-authoring"), "installed");
    assert.deepEqual(fs.readFileSync(document), original);
    assert.equal(fs.existsSync(missing), true);
});

test("Restoration IPC preserves custom locations and existing reminder policy", async t => {
    const f = fixture(t);
    const custom = path.join(f.base, "custom");

    fs.mkdirSync(custom);
    f.management.config.save({ skills: custom });

    const skipped = await f.invoke("skills");

    assert.equal(status(skipped, "tool-creation"), "custom-root");
    assert.equal(status(skipped, "extension-authoring"), "custom-root");
    assert.deepEqual(fs.readdirSync(custom), []);

    f.management.config.reminderPolicy.setGlobalEnabled(false);
    f.management.config.reminderPolicy.setReminderEnabled("prefer-guarded-file-tools", false);

    const policy = path.join(f.data, "reminder-policy.json");
    const before = fs.readFileSync(policy);

    const restored = await f.invoke("reminders");

    assert.equal(status(restored, "prefer-guarded-file-tools"), "installed");
    assert.deepEqual(fs.readFileSync(policy), before);
});

test("Restoration retains individual occupied and deferred outcomes", async t => {
    const f = fixture(t);
    const occupied = path.join(f.roots.skills, "tool-creation");
    const invalid = path.join(f.roots.skills, "invalid");

    fs.mkdirSync(occupied, { recursive: true });
    fs.writeFileSync(path.join(occupied, "unfinished.md"), "Keep this.");

    fs.mkdirSync(invalid);
    fs.writeFileSync(path.join(invalid, "extension.json"), "{broken");

    const result = await f.invoke("skills");

    assert.equal(status(result, "tool-creation"), "occupied");
    assert.equal(status(result, "extension-authoring"), "deferred");
    assert.deepEqual(fs.readdirSync(occupied), ["unfinished.md"]);
    assert.equal(fs.existsSync(path.join(f.roots.skills, "extension-authoring")), false);
});

test("Provisioning rechecks application-owned authorization after asynchronous discovery", async t => {
    const f = fixture(t);

    const service = createDefaultProvisioner({
        sharedDataDirectory: f.data,
        config: createExtensionConfig(f.data)
    });

    let checks = 0;

    const result = await service.provision({ restore: true, kind: "skills" }, {
        checkpoint() {
            checks++;
            if (checks >= 3) throw new Error("Application is no longer available.");
        }
    });

    assert.ok(checks >= 3);
    assert.equal(result.entries.length, 2);
    assert.ok(result.entries.every(entry => entry.status === "deferred"));
    assert.equal(fs.existsSync(f.roots.skills), false);
    assert.equal(fs.existsSync(path.join(f.data, "default-extensions.json")), false);

    const recovered = await service.provision({ restore: true, kind: "skills" });

    assert.ok(recovered.entries.every(entry => entry.status === "installed"));
});

test("Losing the requesting main frame prevents restoration publication", async t => {
    const f = fixture(t);

    f.setCheck(count => {
        if (count >= 4) f.owner.window.webContents.mainFrame = {};
    });

    const result = await f.invoke("skills");

    assert.equal(fs.existsSync(f.roots.skills), false);
    assert.equal(fs.existsSync(path.join(f.data, "default-extensions.json")), false);
    assert.equal(f.management.isBusy(), false);

    if (result.ok) {
        assert.ok(result.defaultProvisioning.entries.every(entry => entry.status === "deferred"));
    } else {
        assert.match(result.error, /requesting window|trust refresh/i);
    }
});