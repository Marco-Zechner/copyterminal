const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { createToolMenuActions } = require("../extensions/tool-menu-actions");
const { definition } = require("./helpers/dynamic-tool-fixtures");

const ID = "example-tool";

function deferred() {
    let resolve;
    const promise = new Promise(accept => { resolve = accept; });

    return { promise, resolve };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-menu-"));
    const root = fs.realpathSync.native(temporary);
    const tools = path.join(root, "tools");
    const data = path.join(root, "data");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(tools);

    function createBundle(id, relativePath = id) {
        const directory = path.join(tools, relativePath);

        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: definition()
        }));

        fs.writeFileSync(path.join(directory, "help.md"), "# Example documentation\n");
        fs.writeFileSync(path.join(directory, "index.cjs"),
            'throw new Error("Menu must never execute implementation code.");');

        return directory;
    }

    const directory = createBundle(ID);
    const implementation = path.join(directory, "index.cjs");

    const config = createExtensionConfig(data);
    config.save({ tools });

    const store = createToolTrustStore(data);
    const confirmations = [];
    const copies = [];

    let confirmation = async () => true;
    let copying = async () => true;
    let idle = true;

    function assertCanChange() {
        if (!idle) throw new Error("Application is busy.");
    }

    const trust = createToolTrustService({
        config, store, assertCanChange,
        async confirmApproval(observation) {
            confirmations.push(observation);

            return confirmation(observation);
        }
    });

    const actions = createToolMenuActions({
        config, store, trust, assertCanChange,
        async copyText(text) {
            copies.push(text);

            return copying(text);
        }
    });

    async function row(id = ID) {
        const snapshot = await actions.load();
        const result = snapshot.rows.find(item => item.id === id);

        assert.ok(result, `Missing Menu row: ${id}`);

        return result;
    }

    async function approve() {
        const current = await row();
        const result = await actions.enable(current.selectionId);

        assert.equal(result.cancelled, false);

        return store.get(ID);
    }

    return {
        root, tools, data, directory, implementation, config, store, trust, actions,
        confirmations, copies, createBundle, row, approve,
        setConfirmation(value) { confirmation = value; },
        setCopying(value) { copying = value; },
        setIdle(value) { idle = value; }
    };
}

test("Menu discovery publishes display rows without approving or executing tools", async t => {
    const f = fixture(t);
    const current = await f.row();

    assert.equal(current.id, ID);
    assert.equal(current.directory, f.directory);
    assert.equal(current.state, "untrusted");
    assert.equal(current.definitionStatus, "definition-ready");

    assert.equal(current.canReview, true);
    assert.equal(current.canEnable, true);
    assert.equal(current.canDisable, false);

    assert.match(current.selectionId, /^[0-9a-f-]{36}$/);

    for (const internal of ["record", "candidate", "approval", "bundle", "revision"]) {
        assert.equal(Object.hasOwn(current, internal), false);
    }

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations.length, 0);
    assert.equal(f.copies.length, 0);

    assert.ok(Object.isFrozen(current));
});

test("Refreshing consumes old selections and invented selection IDs cannot authorize tools", async t => {
    const f = fixture(t);

    const previous = await f.row();
    const current = await f.row();

    assert.notEqual(current.selectionId, previous.selectionId);

    for (const invalid of [
        previous.selectionId,
        ID,
        null,
        { selectionId: current.selectionId, approved: true },
        "00000000-0000-4000-8000-000000000000"
    ]) {
        await assert.rejects(f.actions.enable(invalid), {
            code: "TOOL_SELECTION_CHANGED"
        });
    }

    assert.equal(f.confirmations.length, 0);
    assert.equal(f.store.get(ID), null);

    const enabled = await f.actions.enable(current.selectionId);

    assert.equal(enabled.state, "enabled");
    assert.equal(f.confirmations.length, 1);

    await assert.rejects(f.actions.enable(current.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });
});

test("Enable without Review still requires confirmation, and disable clears approval", async t => {
    const f = fixture(t);

    f.setConfirmation(async () => false);

    const before = await f.row();
    const declined = await f.actions.enable(before.selectionId);

    assert.equal(declined.cancelled, true);
    assert.equal(declined.state, "untrusted");
    assert.equal(f.store.get(ID), null);

    f.setConfirmation(async () => true);

    const record = await f.approve();
    const enabled = await f.row();

    assert.equal(enabled.state, "enabled");
    assert.equal(enabled.canEnable, false);
    assert.equal(enabled.canDisable, true);
    assert.equal(enabled.canReview, true);

    assert.equal(f.confirmations.length, 2);
    assert.equal(f.copies.length, 0);

    const disabled = await f.actions.disable(enabled.selectionId);

    assert.equal(disabled.state, "disabled");
    assert.equal(f.store.get(ID).fingerprint, null);
    assert.notEqual(f.store.get(ID).revision, record.revision);

    const current = await f.row();

    assert.equal(current.state, "disabled");
    assert.equal(current.canEnable, true);
    assert.equal(current.canDisable, false);
});

test("Review copies the prompt without granting trust and binds subsequent approval", async t => {
    const f = fixture(t);
    const current = await f.row();

    const reviewed = await f.actions.review(current.selectionId);

    assert.equal(reviewed.copied, true);
    assert.equal(reviewed.mode, "security-audit");
    assert.equal(f.copies.length, 1);
    assert.ok(f.copies[0].includes(reviewed.fingerprint));
    assert.equal(Object.hasOwn(reviewed, "observation"), false);

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations.length, 0);

    fs.appendFileSync(f.implementation, "\n// Changed since Review.");

    const changed = await f.row();

    await assert.rejects(f.actions.enable(changed.selectionId),
        /reviewed tool version/i);

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations.length, 0);

    const refreshedReview = await f.actions.review((await f.row()).selectionId);
    const enabled = await f.approve();

    assert.equal(enabled.fingerprint, refreshedReview.fingerprint);
    assert.equal(f.confirmations.length, 1);
});

test("Failed clipboard copies do not replace a previously successful Review binding", async t => {
    const f = fixture(t);

    await f.actions.review((await f.row()).selectionId);

    fs.appendFileSync(f.implementation, "\n// Different contents.");

    f.setCopying(async () => false);

    await assert.rejects(f.actions.review((await f.row()).selectionId),
        /unable to copy/i);

    await assert.rejects(f.actions.enable((await f.row()).selectionId),
        /reviewed tool version/i);

    assert.equal(f.confirmations.length, 0);
    assert.equal(f.store.get(ID), null);
});

test("Menu refresh detects changed and missing approved installations without reactivating them", async t => {
    const f = fixture(t);
    const original = await f.approve();
    const bytes = fs.readFileSync(f.implementation);

    fs.appendFileSync(f.implementation, "\n// Modified.");

    const changed = await f.row();

    assert.equal(changed.state, "changed");
    assert.equal(changed.canEnable, true);
    assert.equal(f.store.get(ID).fingerprint, null);

    fs.writeFileSync(f.implementation, bytes);

    assert.equal((await f.row()).state, "changed");

    const reapproved = await f.approve();

    assert.notEqual(reapproved.revision, original.revision);
    assert.equal(reapproved.fingerprint, original.fingerprint);

    const movedOutsideRoot = path.join(f.root, "removed-tool");

    fs.renameSync(f.directory, movedOutsideRoot);

    const missing = await f.actions.load();

    assert.equal(missing.rows.some(row => row.id === ID), false);
    assert.equal(f.store.get(ID).state, "changed");
    assert.equal(f.store.get(ID).fingerprint, null);

    fs.renameSync(movedOutsideRoot, f.directory);

    assert.equal((await f.row()).state, "changed");
});

test("Trusted Review reports improvement mode and leaves the existing revision unchanged", async t => {
    const f = fixture(t);
    const approved = await f.approve();

    const result = await f.actions.review((await f.row()).selectionId);

    assert.equal(result.mode, "improvement");
    assert.equal(result.fingerprint, approved.fingerprint);
    assert.deepEqual(f.store.get(ID), approved);
    assert.equal(f.confirmations.length, 1);
});

test("A changed configured root invalidates displayed selections before approval or Review", async t => {
    const f = fixture(t);
    const selected = await f.row();

    const other = path.join(f.root, "other-tools");

    fs.mkdirSync(other);
    fs.cpSync(f.directory, path.join(other, ID), { recursive: true });

    f.config.save({ tools: other });

    await assert.rejects(f.actions.enable(selected.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });

    await assert.rejects(f.actions.review(selected.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });

    assert.equal(f.confirmations.length, 0);
    assert.equal(f.copies.length, 0);
    assert.equal(f.store.get(ID), null);

    const replacement = await f.row();

    assert.equal(replacement.directory, path.join(other, ID));
    assert.equal(replacement.state, "untrusted");
});

test("Duplicate and invalid tools receive directory-specific repair selections but never approval controls", async t => {
    const f = fixture(t);

    f.createBundle(ID, "duplicate");
    const invalid = f.createBundle("broken-tool");

    fs.unlinkSync(path.join(invalid, "index.cjs"));

    const snapshot = await f.actions.load();

    assert.equal(snapshot.rows.length, 3);

    for (const row of snapshot.rows) {
        assert.notEqual(row.definitionStatus, "definition-ready");
        assert.match(row.selectionId, /^[0-9a-f-]{36}$/);
        assert.equal(row.canReview, true);
        assert.equal(row.canEnable, false);
        assert.equal(row.canDisable, false);

        const refreshed = (await f.actions.load()).rows.find(item => item.directory === row.directory);
        await assert.rejects(f.actions.enable(refreshed.selectionId), { code: "TOOL_SELECTION_CHANGED" });
        await assert.rejects(f.actions.disable(refreshed.selectionId), { code: "TOOL_SELECTION_CHANGED" });

        const result = await f.actions.review(refreshed.selectionId);

        assert.equal(result.mode, "repair");
        assert.equal(result.copied, true);
        assert.equal(result.inventoryComplete, true);
        assert.match(result.fingerprint, /^[0-9a-f]{64}$/);
        assert.ok(result.prompt.includes(JSON.stringify(row.directory)));
        assert.ok(result.prompt.includes(row.definitionStatus));
        assert.ok(result.prompt.includes('FILE "extension.json"'));
        assert.equal(result.prompt, f.copies.at(-1));
        assert.equal(Object.hasOwn(result, "observation"), false);
    }

    assert.equal(f.copies.length, 3);
    assert.equal(f.confirmations.length, 0);
    assert.equal(f.store.load().records.length, 0);
});

test("A stale displayed trust revision cannot overwrite a decision from another instance", async t => {
    const f = fixture(t);

    const stale = await f.row();

    const newer = await f.trust.enable(ID);

    await assert.rejects(f.actions.enable(stale.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });

    assert.deepEqual(f.store.get(ID), newer.record);
    assert.equal(f.confirmations.length, 1);

    const enabled = await f.row();

    const other = createToolTrustStore(f.data);
    const disabled = other.revoke(ID, {
        expectedRevision: newer.record.revision, reason: "disabled"
    });

    await assert.rejects(f.actions.disable(enabled.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });

    assert.deepEqual(f.store.get(ID), disabled);
});

test("Trust service directly rejects an obsolete expected approval revision", async t => {
    const f = fixture(t);

    const enabled = await f.trust.enable(ID);
    const disabled = f.trust.disable(ID, {
        expectedRevision: enabled.record.revision
    });

    await assert.rejects(f.trust.enable(ID, {
        expectedRevision: enabled.record.revision
    }), { code: "TRUST_RECORD_CHANGED" });

    assert.deepEqual(f.store.get(ID), disabled);
    assert.equal(f.confirmations.length, 1);
});

test("Management operations are exclusive and recheck idle state before publishing approval", async t => {
    const f = fixture(t);

    const entered = deferred();
    const finish = deferred();

    f.setConfirmation(async () => {
        entered.resolve();

        return finish.promise;
    });

    const selected = await f.row();
    const pending = f.actions.enable(selected.selectionId);

    try {
        await entered.promise;

        await assert.rejects(f.actions.load(), /operation is in progress/i);
        await assert.rejects(f.actions.review(selected.selectionId),
            /operation is in progress/i);

        f.setIdle(false);
    } finally {
        finish.resolve(true);
    }

    await assert.rejects(pending, /application is busy/i);

    assert.equal(f.store.get(ID), null);

    const next = await f.row();

    await assert.rejects(f.actions.enable(next.selectionId), /application is busy/i);

    f.setIdle(true);
    f.setConfirmation(async () => true);

    assert.equal((await f.approve()).state, "enabled");
});

test("A failed refresh invalidates all previously displayed management selections", async t => {
    const f = fixture(t);
    const current = await f.row();

    fs.mkdirSync(f.data, { recursive: true });
    const file = path.join(f.data, "tool-trust.json");

    fs.writeFileSync(file, "{");

    await assert.rejects(f.actions.load(), /invalid tool-trust\.json/i);

    await assert.rejects(f.actions.enable(current.selectionId), {
        code: "TOOL_SELECTION_CHANGED"
    });

    assert.equal(f.confirmations.length, 0);

    fs.unlinkSync(file);

    assert.equal((await f.row()).state, "untrusted");
});