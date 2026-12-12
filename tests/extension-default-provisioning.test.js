const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { acquireConfigLock } = require("../config-lock");
const { createExtensionConfig } = require("../extensions/config");
const { createSkillService } = require("../extensions/skill-service");
const { createReminderService } = require("../extensions/reminder-service");
const {
    createDefaultProvisioner, DEFAULT_EXTENSIONS
} = require("../extensions/default-provisioning");

const IDS = ["extension-authoring", "tool-creation"];
const REMINDER = "prefer-guarded-file-tools";
const RECOVERY = "recover-before-retrying";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-provisioning-"));
    const base = fs.realpathSync.native(temporary);
    const data = path.join(base, "data");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const config = createExtensionConfig(data);
    const roots = config.load().roots;

    function reopen() {
        return createDefaultProvisioner({
            sharedDataDirectory: data,
            config: createExtensionConfig(data)
        });
    }

    function installSkill(id, relativePath = id) {
        const source = DEFAULT_EXTENSIONS.find(entry => entry.kind === "skills" && entry.id === id);
        const destination = path.join(roots.skills, relativePath);

        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.cpSync(source.directory, destination, { recursive: true, force: false, errorOnExist: true });

        return destination;
    }

    const stateFile = path.join(data, "default-extensions.json");

    function considered() {
        return JSON.parse(fs.readFileSync(stateFile, "utf8")).considered;
    }

    return {
        base, data, config, roots, reopen, installSkill, stateFile, considered,
        provisioner: reopen()
    };
}

function status(report, id) {
    const entry = report.entries.find(entry => entry.id === id);

    assert.ok(entry, `Missing provisioning result: ${id}`);

    return entry.status;
}

test("A new installation provisions the exact shipped declarative resources", async t => {
    const f = fixture(t);

    const report = await f.provisioner.provision();

    assert.equal(report.entries.length, 4);
    assert.ok(report.entries.every(entry => entry.status === "installed"));

    for (const entry of DEFAULT_EXTENSIONS) {
        const destination = path.join(f.roots[entry.kind], entry.id);
        const names = fs.readdirSync(destination).sort();
        const expected = entry.kind === "skills"
            ? ["LOD0.md", "LOD1.md", "LOD2.md", "extension.json"]
            : ["extension.json", "reminder.md"];

        assert.deepEqual(names, expected);

        for (const name of names) {
            assert.deepEqual(fs.readFileSync(path.join(destination, name)),
                fs.readFileSync(path.join(entry.directory, name)));
        }
    }

    assert.deepEqual(f.considered(), [
        "reminders:prefer-guarded-file-tools",
        "reminders:recover-before-retrying",
        "skills:extension-authoring",
        "skills:tool-creation"
    ]);

    assert.equal(fs.existsSync(f.roots.tools), false);
    assert.equal(fs.existsSync(path.join(f.data, "tool-trust.json")), false);
    assert.equal(fs.existsSync(path.join(f.data, "reminder-policy.json")), false);
    assert.equal(fs.existsSync(path.join(f.data, "extension-settings.json")), false);

    const skills = await createSkillService({ config: f.config }).list({});
    const reminders = await createReminderService({ config: f.config }).list();

    assert.equal(skills.complete, true);
    assert.deepEqual(skills.entries.map(entry => entry.id).sort(), IDS);
    assert.ok(skills.entries.every(entry => entry.associatedTools.total === 0));

    assert.equal(reminders.complete, true);
    assert.deepEqual(reminders.entries.map(entry => entry.id).sort(), [REMINDER, RECOVERY]);
    assert.ok(reminders.entries.every(entry => entry.status === "definition-ready"));
});

test("Adding a shipped identity to a previously provisioned collection respects deletion and customization", async t => {
    const f = fixture(t);
    const existing = f.installSkill("tool-creation");
    const document = path.join(existing, "LOD1.md");
    fs.appendFileSync(document, "\nExisting user customization.");
    const before = fs.readFileSync(document);

    const earlier = ["reminders:prefer-guarded-file-tools", "skills:extension-authoring", "skills:tool-creation"];
    fs.writeFileSync(f.stateFile, JSON.stringify({ version: 1, considered: earlier }));
    f.config.reminderPolicy.setReminderEnabled(RECOVERY, false);
    const policyFile = path.join(f.data, "reminder-policy.json");
    const policy = fs.readFileSync(policyFile);

    const report = await f.reopen().provision();

    assert.equal(status(report, RECOVERY), "installed");
    assert.equal(status(report, REMINDER), "already-considered");
    assert.equal(status(report, "tool-creation"), "already-considered");
    assert.equal(status(report, "extension-authoring"), "already-considered");
    assert.deepEqual(f.considered(), [...earlier, `reminders:${RECOVERY}`].sort());
    assert.deepEqual(fs.readFileSync(document), before);
    assert.deepEqual(fs.readFileSync(policyFile), policy);
    assert.equal(fs.existsSync(path.join(f.roots.skills, "extension-authoring")), false);
    assert.equal(fs.existsSync(path.join(f.roots.reminders, REMINDER)), false);

    const shipped = DEFAULT_EXTENSIONS.find(entry => entry.id === RECOVERY);
    for (const filename of ["extension.json", "reminder.md"]) {
        assert.deepEqual(fs.readFileSync(path.join(f.roots.reminders, RECOVERY, filename)),
            fs.readFileSync(path.join(shipped.directory, filename)));
    }
});

test("Subsequent startups preserve customizations and intentional removal", async t => {
    const f = fixture(t);

    await f.provisioner.provision();

    const customized = path.join(f.roots.skills, "tool-creation", "LOD1.md");
    const removed = path.join(f.roots.skills, "extension-authoring");

    fs.appendFileSync(customized, "\nUser customization.");
    const expected = fs.readFileSync(customized);
    fs.rmSync(removed, { recursive: true });

    const before = fs.readFileSync(f.stateFile);
    const report = await f.reopen().provision();

    assert.ok(report.entries.every(entry => entry.status === "already-considered"));
    assert.deepEqual(fs.readFileSync(customized), expected);
    assert.deepEqual(fs.readFileSync(f.stateFile), before);
    assert.equal(fs.existsSync(removed), false);
});

test("Provisioning preserves an existing identity in an organizational directory", async t => {
    const f = fixture(t);
    const existing = f.installSkill("tool-creation", "my-skills/renamed-directory");
    const document = path.join(existing, "LOD1.md");

    fs.appendFileSync(document, "\nExisting user guidance.");
    const before = fs.readFileSync(document);

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "existing-identity");
    assert.equal(status(report, "extension-authoring"), "installed");
    assert.equal(fs.existsSync(path.join(f.roots.skills, "tool-creation")), false);
    assert.deepEqual(fs.readFileSync(document), before);

    fs.rmSync(existing, { recursive: true });

    assert.equal(status(await f.reopen().provision(), "tool-creation"), "already-considered");
    assert.equal(fs.existsSync(path.join(f.roots.skills, "tool-creation")), false);
});

test("An occupied destination is never merged with or overwritten", async t => {
    const f = fixture(t);
    const destination = path.join(f.roots.skills, "tool-creation");

    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, "unfinished.md"), "User work.");

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "occupied");
    assert.deepEqual(fs.readdirSync(destination), ["unfinished.md"]);

    fs.rmSync(destination, { recursive: true });

    assert.equal(status(await f.reopen().provision(), "tool-creation"), "already-considered");
    assert.equal(fs.existsSync(destination), false);
});

test("Unidentified invalid bundles defer missing defaults rather than introduce conflicts", async t => {
    const f = fixture(t);
    const broken = path.join(f.roots.skills, "nested", "unfinished");

    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, "extension.json"), "{broken");

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "deferred");
    assert.equal(status(report, "extension-authoring"), "deferred");
    assert.equal(status(report, REMINDER), "installed");

    assert.equal(status(report, RECOVERY), "installed");
    assert.deepEqual(f.considered(), [`reminders:${REMINDER}`, `reminders:${RECOVERY}`]);
    assert.equal(fs.readFileSync(path.join(broken, "extension.json"), "utf8"), "{broken");

    fs.rmSync(broken, { recursive: true });

    const recovered = await f.reopen().provision();

    assert.equal(status(recovered, "tool-creation"), "installed");
    assert.equal(status(recovered, "extension-authoring"), "installed");
});

test("Custom extension roots are skipped without recording their defaults", async t => {
    const f = fixture(t);
    const custom = path.join(f.base, "custom-skills");

    fs.mkdirSync(custom);
    f.config.save({ skills: custom });

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "custom-root");
    assert.equal(status(report, "extension-authoring"), "custom-root");
    assert.equal(status(report, REMINDER), "installed");
    assert.deepEqual(fs.readdirSync(custom), []);
    assert.equal(status(report, RECOVERY), "installed");
    assert.deepEqual(f.considered(), [`reminders:${REMINDER}`, `reminders:${RECOVERY}`]);
    assert.equal(fs.existsSync(f.roots.skills), false);

    f.config.save({ skills: null });

    const restoredDefault = await f.reopen().provision();

    assert.equal(status(restoredDefault, "tool-creation"), "installed");
    assert.equal(status(restoredDefault, "extension-authoring"), "installed");
    assert.deepEqual(fs.readdirSync(custom), []);
});

test("An overlapping custom root prevents provisioning into that location", async t => {
    const f = fixture(t);

    fs.mkdirSync(f.roots.skills, { recursive: true });
    f.config.save({ tools: f.roots.skills });

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "deferred");
    assert.equal(status(report, "extension-authoring"), "deferred");
    assert.deepEqual(fs.readdirSync(f.roots.skills), []);
});

test("Explicit restoration recreates missing defaults but preserves existing files and reminder policy", async t => {
    const f = fixture(t);

    await f.provisioner.provision();

    const missing = path.join(f.roots.skills, "extension-authoring");
    const existing = path.join(f.roots.skills, "tool-creation", "LOD1.md");

    fs.rmSync(missing, { recursive: true });
    fs.appendFileSync(existing, "\nKeep customization.");
    const original = fs.readFileSync(existing);

    f.config.reminderPolicy.setGlobalEnabled(false);
    f.config.reminderPolicy.setReminderEnabled(REMINDER, false);

    const policyFile = path.join(f.data, "reminder-policy.json");
    const policy = fs.readFileSync(policyFile);

    fs.rmSync(path.join(f.roots.reminders, REMINDER), { recursive: true });
    fs.rmSync(path.join(f.roots.reminders, RECOVERY), { recursive: true });

    const report = await f.reopen().provision({ restore: true });

    assert.equal(status(report, "extension-authoring"), "installed");
    assert.equal(status(report, "tool-creation"), "existing-identity");
    assert.equal(status(report, REMINDER), "installed");
    assert.equal(status(report, RECOVERY), "installed");
    assert.deepEqual(fs.readFileSync(existing), original);
    assert.deepEqual(fs.readFileSync(policyFile), policy);

    assert.equal(f.config.reminderPolicy.load().enabled, false);
    assert.ok(f.config.reminderPolicy.load().disabledIds.includes(REMINDER));
});

test("Restoration refuses custom storage locations", async t => {
    const f = fixture(t);
    const custom = path.join(f.base, "custom");

    fs.mkdirSync(custom);
    f.config.save({ skills: custom });

    const report = await f.provisioner.provision({ restore: true, kind: "skills" });

    assert.equal(report.entries.length, 2);
    assert.ok(report.entries.every(entry => entry.status === "custom-root"));
    assert.deepEqual(fs.readdirSync(custom), []);
    assert.equal(fs.existsSync(f.stateFile), false);
});

test("Malformed provisioning state is preserved without installing anything", async t => {
    const f = fixture(t);

    fs.mkdirSync(f.data, { recursive: true });
    fs.writeFileSync(f.stateFile, "{broken");

    await assert.rejects(f.provisioner.provision());

    assert.equal(fs.readFileSync(f.stateFile, "utf8"), "{broken");
    assert.equal(fs.existsSync(f.roots.skills), false);
    assert.equal(fs.existsSync(f.roots.reminders), false);
});

test("Provisioning never follows a redirected default storage directory", async t => {
    const f = fixture(t);
    const external = path.join(f.base, "external");

    fs.mkdirSync(external);
    fs.mkdirSync(f.data);

    fs.symlinkSync(external, path.join(f.data, "extensions"),
        process.platform === "win32" ? "junction" : "dir");

    const report = await f.provisioner.provision();

    assert.ok(report.entries.every(entry => entry.status === "deferred"));
    assert.deepEqual(fs.readdirSync(external), []);
    assert.equal(fs.existsSync(f.stateFile), false);
});

test("Interrupted publication leaves user-visible partial files without automatic repair", async t => {
    const f = fixture(t);
    const destination = path.join(f.roots.skills, "tool-creation");
    const originalWrite = fs.writeFileSync;

    t.mock.method(fs, "writeFileSync", function(file, ...args) {
        if (file === path.join(destination, "LOD1.md")) {
            throw new Error("Simulated publication interruption.");
        }

        return originalWrite.call(fs, file, ...args);
    });

    const report = await f.provisioner.provision();

    assert.equal(status(report, "tool-creation"), "failed");
    assert.ok(f.considered().includes("skills:tool-creation"));
    assert.deepEqual(fs.readdirSync(destination), ["LOD2.md"]);
    assert.equal(fs.existsSync(path.join(destination, "extension.json")), false);

    const reopened = await f.reopen().provision();

    assert.equal(status(reopened, "tool-creation"), "already-considered");

    const restore = await f.reopen().provision({ restore: true, kind: "skills" });

    assert.equal(status(restore, "tool-creation"), "occupied");
    assert.deepEqual(fs.readdirSync(destination), ["LOD2.md"]);
});

test("Provisioning locks exclude concurrent provisioning and root configuration changes", async t => {
    const f = fixture(t);

    fs.mkdirSync(f.data, { recursive: true });

    const release = acquireConfigLock(path.join(f.data, "extension-settings.json"));

    try {
        await assert.rejects(f.provisioner.provision(), error => error.code === "CONFIG_LOCK_BUSY");
        assert.equal(fs.existsSync(f.stateFile), false);
    } finally {
        release();
    }

    const first = f.provisioner.provision();
    const competing = f.reopen().provision();

    await assert.rejects(competing, error => error.code === "CONFIG_LOCK_BUSY");

    assert.throws(() => f.config.save({ skills: null }),
        error => error.code === "CONFIG_LOCK_BUSY");

    const result = await first;

    assert.ok(result.entries.every(entry => entry.status === "installed"));
    assert.equal(fs.existsSync(`${f.stateFile}.lock`), false);
    assert.equal(fs.existsSync(path.join(f.data, "extension-settings.json.lock")), false);
});