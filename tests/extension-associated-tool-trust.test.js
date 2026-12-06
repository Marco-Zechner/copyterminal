const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { createToolMenuActions } = require("../extensions/tool-menu-actions");
const { createAuthorizedAgentRegistry } = require("../extensions/authorized-agent");
const { createExtensionManagementTool } = require("../extensions/management");
const { createSkillService } = require("../extensions/skill-service");
const { createToolAuthoring, createStarterFiles } = require("../extensions/tool-authoring");

const ID = "github-status";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-associated-trust-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "data");
    const cwd = path.join(root, "project");
    const config = createExtensionConfig(data);
    const settings = config.load();
    const store = createToolTrustStore(data);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(cwd);

    let confirmationCount = 0;
    let confirmation = async () => true;
    const copies = [];

    const trust = createToolTrustService({
        config, store,
        async confirmApproval(observation) {
            confirmationCount++;
            return confirmation(observation);
        }
    });

    const menu = createToolMenuActions({
        config, store, trust,
        async copyText(text) {
            copies.push(text);
            return true;
        }
    });

    const registry = createAuthorizedAgentRegistry({ config, store, trust });
    const management = createExtensionManagementTool({ config });
    const skills = createSkillService({ config });
    const authoring = createToolAuthoring({ config });

    function skill(id = "github") {
        const directory = path.join(settings.roots.skills, id);

        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));
        fs.writeFileSync(path.join(directory, "LOD2.md"), "Git repository workflow.");
        fs.writeFileSync(path.join(directory, "LOD1.md"), "Repository instructions.");
        fs.writeFileSync(path.join(directory, "LOD0.md"), "Complete repository instructions.");

        return directory;
    }

    function tool(id = ID, container = settings.roots.tools) {
        const directory = path.join(container, id);

        fs.mkdirSync(directory, { recursive: true });

        for (const file of createStarterFiles(id)) {
            fs.writeFileSync(path.join(directory, file.name), file.content);
        }

        return directory;
    }

    function associated(owner, id = ID) {
        return tool(id, path.join(owner, "tools"));
    }

    async function row(id = ID) {
        const rows = (await menu.load()).rows.filter(item => item.id === id);

        assert.equal(rows.length, 1, `Expected one Menu row for ${id}.`);

        return rows[0];
    }

    return {
        root, data, cwd, config, settings, store, trust, menu, registry,
        management, skills, authoring, skill, tool, associated, row, copies,
        confirmations: () => confirmationCount,
        setConfirmation(value) { confirmation = value; }
    };
}

function batch(...lines) {
    return ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n");
}

function invocation(id = ID) {
    return batch(`~~:${id} message="Associated worker probe"`);
}

function execute(snapshot, source, cwd) {
    return new Promise((resolve, reject) => {
        let output = "";

        const started = snapshot.service.run({
            input: source, cwd,
            onOutput(value) { output += String(value ?? ""); },
            onExit(exit) { resolve({ exit, output }); }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

function decode(result) {
    assert.equal(result.ok, true, result.error);
    return JSON.parse(result.output.slice(result.structuralPrefixChars));
}

test("Retrieving a skill never approves or activates its associated tool", async t => {
    const f = fixture(t);
    const owner = f.skill();
    const directory = f.associated(owner);

    const document = await f.skills.get({ id: "github", lod: 0 });

    assert.equal(document.content, "Complete repository instructions.");

    const observed = await f.trust.inspect(ID);

    assert.equal(observed.status, "untrusted");
    assert.equal(observed.approval.root, f.settings.roots.skills);
    assert.equal(observed.approval.directory, directory);
    assert.equal(observed.candidate.entry.origin.kind, "skill");
    assert.equal(observed.candidate.entry.origin.skillId, "github");
    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations(), 0);

    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, []);
    assert.equal(snapshot.service.parse(invocation()).ok, false);
});

test("An associated tool can be reviewed and explicitly approved through the existing Menu", async t => {
    const f = fixture(t);
    const directory = f.associated(f.skill());

    const initial = await f.row();

    assert.equal(initial.state, "untrusted");
    assert.equal(initial.canReview, true);
    assert.equal(initial.canEnable, true);
    assert.equal(initial.origin.kind, "skill");
    assert.equal(initial.origin.skillId, "github");

    const reviewed = await f.menu.review(initial.selectionId);

    assert.equal(reviewed.copied, true);
    assert.equal(reviewed.mode, "security-audit");
    assert.ok(reviewed.prompt.includes(JSON.stringify(directory)));
    assert.ok(reviewed.prompt.includes(JSON.stringify(f.settings.roots.skills)));
    assert.equal(reviewed.prompt, f.copies[0]);
    assert.equal(f.store.get(ID), null);

    f.setConfirmation(async () => false);

    const cancelled = await f.menu.enable((await f.row()).selectionId);

    assert.equal(cancelled.cancelled, true);
    assert.equal(f.store.get(ID), null);

    f.setConfirmation(async observation => {
        assert.equal(observation.approval.root, f.settings.roots.skills);
        assert.equal(observation.approval.fingerprint, reviewed.fingerprint);
        return true;
    });

    const enabled = await f.menu.enable((await f.row()).selectionId);

    assert.equal(enabled.state, "enabled");
    assert.equal(f.confirmations(), 2);

    const record = f.store.get(ID);

    assert.equal(record.root, f.settings.roots.skills);
    assert.equal(record.directory, directory);
    assert.equal(record.fingerprint, reviewed.fingerprint);
    assert.equal((await f.row()).state, "enabled");
});

test("An approved associated tool uses authoritative Help and verified worker staging", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const directory = f.associated(f.skill());

    await f.trust.enable(ID);

    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, [ID]);
    assert.equal(snapshot.bindings[0].root, f.settings.roots.skills);
    assert.equal(snapshot.bindings[0].directory, directory);
    assert.equal(snapshot.service.parse(invocation()).ok, true);

    const result = await execute(snapshot, batch(
        `~~:help tool="${ID}"`,
        `~~:${ID} message="Associated worker probe"`
    ), f.cwd);

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /Starter tool that returns the supplied message/);
    assert.match(result.output, /Associated worker probe/);
    assert.deepEqual(fs.readdirSync(f.cwd), []);

    assert.equal(await f.trust.verifyAuthorization(
        (await f.trust.inspect(ID)).candidate, snapshot.bindings[0]), true);
});

test("A newly introduced cross-location conflict revokes an existing standalone approval", async t => {
    const f = fixture(t);
    const standalone = f.tool();

    await f.trust.enable(ID);

    const previous = await f.trust.inspect(ID);
    const snapshot = await f.registry.build();

    assert.equal(previous.approval.root, f.settings.roots.tools);
    assert.equal(previous.approval.directory, standalone);
    assert.deepEqual(snapshot.toolIds, [ID]);

    const nested = f.associated(f.skill());

    assert.equal(await f.trust.verifyAuthorization(previous.candidate, previous.record), false);
    assert.equal(f.store.get(ID).state, "changed");
    assert.equal(f.store.get(ID).fingerprint, null);

    const conflicted = await f.menu.load();
    const rows = conflicted.rows.filter(row => row.id === ID);

    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.definitionStatus === "conflict"));
    assert.ok(rows.every(row => !row.canEnable && !row.canDisable && row.canReview));

    const refreshed = await f.registry.build();

    assert.deepEqual(refreshed.toolIds, []);
    assert.equal(refreshed.service.parse(invocation()).ok, false);

    fs.rmSync(nested, { recursive: true });

    const restored = await f.trust.inspect(ID);

    assert.equal(restored.status, "changed");
    assert.equal(restored.approval.fingerprint, previous.approval.fingerprint);
    assert.deepEqual((await f.registry.build()).toolIds, []);
});

test("An identical bundle moved from Skills to standalone storage requires fresh approval", async t => {
    const f = fixture(t);
    const directory = f.associated(f.skill());

    await f.trust.enable(ID);

    const previous = await f.trust.inspect(ID);

    fs.mkdirSync(f.settings.roots.tools, { recursive: true });
    const destination = path.join(f.settings.roots.tools, ID);
    fs.renameSync(directory, destination);

    const moved = await f.trust.inspect(ID);

    assert.equal(moved.status, "changed");
    assert.equal(moved.approval.root, f.settings.roots.tools);
    assert.equal(moved.approval.directory, destination);
    assert.equal(moved.approval.fingerprint, previous.approval.fingerprint);
    assert.equal(f.store.get(ID).fingerprint, null);

    await assert.rejects(f.trust.enable(ID, { review: previous }), /reviewed tool version/i);

    assert.equal(f.confirmations(), 1);
    assert.deepEqual((await f.registry.build()).toolIds, []);
});

test("Invalidating the containing skill removes its tool and clears prior executable approval", async t => {
    const f = fixture(t);
    const owner = f.skill();

    f.associated(owner);
    await f.trust.enable(ID);

    fs.unlinkSync(path.join(owner, "LOD1.md"));

    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, []);
    assert.equal(f.store.get(ID).state, "changed");

    fs.writeFileSync(path.join(owner, "LOD1.md"), "Repaired intermediate instructions.");

    assert.equal((await f.trust.inspect(ID)).status, "changed");
    assert.deepEqual((await f.registry.build()).toolIds, []);
});

test("Creating a conflict during native confirmation cannot establish an approval", async t => {
    const f = fixture(t);

    f.associated(f.skill());

    f.setConfirmation(async () => {
        f.tool();
        return true;
    });

    await assert.rejects(f.trust.enable(ID), /changed during approval/i);

    assert.equal(f.confirmations(), 1);
    assert.equal(f.store.get(ID), null);
    assert.deepEqual((await f.registry.build()).toolIds, []);
});

test("A Skills location change invalidates retained Menu selections and registry preparations", async t => {
    const f = fixture(t);

    f.associated(f.skill());

    const selected = await f.row();

    await f.trust.enable(ID);

    const snapshot = await f.registry.build();
    const alternative = path.join(f.root, "alternative-skills");

    fs.mkdirSync(alternative);

    f.config.save({ skills: alternative });

    await assert.rejects(f.menu.review(selected.selectionId), { code: "TOOL_SELECTION_CHANGED" });

    assert.throws(() => snapshot.assertCurrentApprovals(), /location changed/i);

    const refreshed = await f.registry.build();

    assert.deepEqual(refreshed.toolIds, []);
    assert.equal(f.store.get(ID).state, "changed");
});

test("Installing unrelated Skills content preserves an unchanged standalone approval", async t => {
    const f = fixture(t);

    f.tool("standalone-example");

    const approval = (await f.trust.enable("standalone-example")).record;

    f.associated(f.skill());

    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, ["standalone-example"]);
    assert.deepEqual(f.store.get("standalone-example"), approval);
    assert.equal(f.store.get(ID), null);
    assert.equal(snapshot.service.parse(invocation("standalone-example")).ok, true);
    assert.equal(snapshot.service.parse(invocation(ID)).ok, false);
});

test("Management lists and validates associated candidates and rejects ambiguous identities", async t => {
    const f = fixture(t);
    const directory = f.associated(f.skill());

    const listed = decode(await f.management.run({ action: "list" }));
    const entry = listed.tools.entries.find(item => item.id === ID);

    assert.ok(entry);
    assert.equal(entry.directory, directory);
    assert.equal(entry.origin.kind, "skill");
    assert.equal(entry.origin.skillId, "github");
    assert.equal(entry.status, "definition-ready");

    const validated = decode(await f.management.run({ action: "validate-tool", id: ID }));

    assert.equal(validated.authorizationGranted, false);
    assert.equal(validated.origin.kind, "skill");

    f.tool();

    const duplicate = await f.management.run({ action: "validate-tool", id: ID });

    assert.equal(duplicate.ok, false);
    assert.match(duplicate.error, /multiple candidates/i);
    assert.equal(f.store.get(ID), null);
});

test("Starter authoring rejects an existing associated identity without creating files", async t => {
    const f = fixture(t);

    f.associated(f.skill());
    fs.mkdirSync(f.settings.roots.tools, { recursive: true });

    await assert.rejects(f.authoring.createStarter({
        id: ID, expectedRoot: f.settings.roots.tools
    }), /already exists/i);

    assert.deepEqual(fs.readdirSync(f.settings.roots.tools), []);
    assert.equal(f.store.get(ID), null);
});