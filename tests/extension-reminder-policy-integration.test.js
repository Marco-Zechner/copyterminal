const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const agent = require("../agent");
const { createExtensionConfig } = require("../extensions/config");
const { createReminderEngine } = require("../extensions/reminder-engine");
const { createExtensionActions, registerExtensionIpc } = require("../extensions/actions");
const { buildCombinedToolCatalog } = require("../extensions/tool-catalog");

const ID = "prefer-guarded-file-tools";
const SOURCE = "echo 'example' > README.md";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminder-policy-integration-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "data");
    const config = createExtensionConfig(data);
    const cwd = path.join(root, "project");

    fs.mkdirSync(cwd);

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    function bundle(id = ID, definition = { detector: "native-file-tool", cooldownRuns: 3 }) {
        const directory = path.join(config.load().roots.reminders, id);

        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "reminders", id, definition
        }));
        fs.writeFileSync(path.join(directory, "reminder.md"), "Prefer guarded file tools when appropriate.");

        return directory;
    }

    return { root, data, config, cwd, bundle, policy: config.reminderPolicy };
}

function record() {
    return { ordinal: 1, status: "done", module: { type: "bash", value: SOURCE } };
}

function observation() {
    return {
        detector: "native-file-tool", tool: "bash", operation: "write-text",
        suggestedTools: ["write", "replace"], reason: "A simple literal text write."
    };
}

function execute(f, lines) {
    return new Promise((resolve, reject) => {
        let output = "";

        const started = agent.run({
            input: ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n"),
            cwd: f.cwd, extensionConfig: f.config,
            onOutput(value, metadata) {
                if (!metadata?.event && metadata?.stream !== "diagnostic") output += String(value ?? "");
            },
            onExit(exit) { resolve({ exit, output }); }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

test("Configured reminder evaluation enforces cooldowns before detector work and counts ordinary Agent runs", async t => {
    const f = fixture(t);
    f.bundle();

    let detections = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect() { detections++; return observation(); }
    });

    const first = await engine.evaluate([record()]);
    assert.deepEqual(first.entries.map(entry => entry.id), [ID]);
    assert.equal(f.policy.load().run, 1);
    assert.equal(detections, 1);

    const second = await engine.evaluate([record()]);
    assert.deepEqual(second.entries, []);
    assert.equal(detections, 1);
    assert.equal(f.policy.load().run, 2);

    for (let i = 0; i < 2; i++) {
        const result = await execute(f, ["~~:echo ordinary-run"]);

        assert.equal(result.exit.code, 0, result.output);
        assert.equal(Object.hasOwn(result.exit, "reminderReport"), false);
    }

    const reopened = createExtensionConfig(f.data);
    assert.equal(reopened.reminderPolicy.load().run, 4);

    const fifth = await engine.evaluate([record()]);
    assert.deepEqual(fifth.entries.map(entry => entry.id), [ID]);
    assert.equal(detections, 2);
    assert.equal(f.policy.load().run, 5);
});

test("Global and individual disable settings suppress detector work without clearing cooldown history", async t => {
    const f = fixture(t);
    f.bundle(ID, { detector: "native-file-tool", cooldownRuns: 0 });

    let detections = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect() { detections++; return observation(); }
    });

    assert.equal((await engine.evaluate([record()])).entries.length, 1);

    f.policy.setGlobalEnabled(false);
    assert.deepEqual((await engine.evaluate([record()])).entries, []);
    assert.equal(detections, 1);
    assert.equal(f.policy.load().deliveries[0].run, 1);

    f.policy.setGlobalEnabled(true);
    f.policy.setReminderEnabled(ID, false);

    assert.deepEqual((await engine.evaluate([record()])).entries, []);
    assert.equal(detections, 1);
    assert.equal(f.policy.load().deliveries[0].run, 1);

    f.policy.setReminderEnabled(ID, true);

    assert.equal((await engine.evaluate([record()])).entries.length, 1);
    assert.equal(detections, 2);
    assert.equal(f.policy.load().run, 4);
    assert.equal(f.policy.load().deliveries[0].run, 4);
});

test("Policy changes, cancellation and another instance's delivery prevent stale guidance publication", async t => {
    const f = fixture(t);
    f.bundle();

    const changed = createReminderEngine({
        config: f.config,
        async detect() {
            const other = createExtensionConfig(f.data).reminderPolicy;
            other.setGlobalEnabled(false);
            other.setGlobalEnabled(true);
            return observation();
        }
    });

    assert.deepEqual((await changed.evaluate([record()])).entries, []);
    assert.deepEqual(f.policy.load().deliveries, []);

    const controller = new AbortController();

    const cancelled = createReminderEngine({
        config: f.config,
        async detect() {
            controller.abort();
            return observation();
        }
    });

    assert.deepEqual((await cancelled.evaluate([record()], { signal: controller.signal })).entries, []);
    assert.deepEqual(f.policy.load().deliveries, []);

    let competingClaim;

    const competing = createReminderEngine({
        config: f.config,
        async detect() {
            const other = createExtensionConfig(f.data).reminderPolicy;
            const run = other.beginRun();
            const root = fs.realpathSync.native(f.config.load().roots.reminders);

            competingClaim = other.claim(run, root, [{ id: ID, cooldownRuns: 3 }]);

            return observation();
        }
    });

    const result = await competing.evaluate([record()]);

    assert.deepEqual(competingClaim, [ID]);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(f.policy.load().deliveries.length, 1);
    assert.equal(f.policy.load().deliveries[0].run, f.policy.load().run);
});

test("Corrupt reminder policy suppresses advisory evaluation without changing actual Agent outcomes", async t => {
    const f = fixture(t);
    f.bundle();

    const file = path.join(f.data, "reminder-policy.json");

    fs.writeFileSync(file, "{ malformed");

    let detections = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect() {
            detections++;
            return observation();
        }
    });

    const report = await engine.evaluate([record()]);

    assert.deepEqual(report.entries, []);
    assert.deepEqual(report.diagnostics, [{ code: "EVALUATION_FAILED", id: null }]);
    assert.equal(detections, 0);

    const result = await execute(f, ["~~:echo ordinary-success"]);

    assert.equal(result.exit.code, 0, result.output);
    assert.equal(Object.hasOwn(result.exit, "reminderReport"), false);
    assert.match(result.output, /ordinary-success/);
    assert.equal(fs.readFileSync(file, "utf8"), "{ malformed");
});

test("Authorized extension management exposes descriptive reminder settings and rejects invalid mutations", async t => {
    const f = fixture(t);
    f.bundle();
    f.bundle("invalid-reminder", { detector: "unsupported" });

    let idle = true;

    const actions = createExtensionActions({
        config: f.config,
        async chooseDirectory() { return null; },
        assertCanChange() {
            if (!idle) throw new Error("Application is busy.");
        }
    });

    const handlers = new Map();
    const owner = { frame: {} };

    registerExtensionIpc({
        handle(channel, handler) { handlers.set(channel, handler); }
    }, actions, {
        authorizeSender: event => event.owner === owner ? owner : null,
        toolMenu: {
            async load() {
                const catalog = await buildCombinedToolCatalog(f.config.load());
                return { ...catalog, rows: [] };
            },
            async review() { throw new Error("Unexpected review."); },
            async enable() { throw new Error("Unexpected approval."); },
            async disable() { throw new Error("Unexpected approval change."); }
        }
    });

    const invoke = (channel, argument, sender = owner) => handlers.get(channel)({ owner: sender }, argument);
    const set = request => invoke("extensions:set-reminder-policy", request);

    const initial = await invoke("extensions:load");

    assert.equal(initial.ok, true, initial.error);
    assert.deepEqual(initial.reminderMenu.policy, { enabled: true, disabledIds: [] });
    assert.equal(initial.reminderMenu.entries.find(row => row.id === ID).status, "definition-ready");
    assert.equal(initial.reminderMenu.entries.find(row => row.id === "invalid-reminder").status, "invalid-definition");
    assert.equal(Object.hasOwn(initial.reminderMenu.policy, "deliveries"), false);

    const denied = await invoke("extensions:set-reminder-policy", { enabled: false }, {});

    assert.equal(denied.ok, false);
    assert.equal(f.policy.load().enabled, true);

    idle = false;
    assert.equal((await set({ enabled: false })).ok, false);
    idle = true;

    for (const request of [
        { enabled: "false" }, { id: "../outside", enabled: false },
        { id: "missing", enabled: false }, { id: "invalid-reminder", enabled: false },
        { enabled: false, run: 100 }
    ]) {
        assert.equal((await set(request)).ok, false);
    }

    assert.equal((await set({ id: ID, enabled: false })).ok, true);
    assert.equal((await set({ enabled: false })).ok, true);

    const loaded = await invoke("extensions:load");

    assert.equal(loaded.ok, true, loaded.error);
    assert.deepEqual(loaded.reminderMenu.policy, { enabled: false, disabledIds: [ID] });

    assert.equal((await set({ enabled: true })).ok, true);
    assert.equal((await set({ id: ID, enabled: true })).ok, true);
    assert.deepEqual(f.policy.load().disabledIds, []);

    fs.writeFileSync(path.join(f.data, "reminder-policy.json"), "{ malformed");

    const damaged = await invoke("extensions:load");

    assert.equal(damaged.ok, true, damaged.error);
    assert.equal(damaged.reminderMenu.policy, null);
    assert.equal(damaged.toolMenu.complete, true);
});