const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { acquireConfigLock } = require("../config-lock");
const { definition } = require("./helpers/dynamic-tool-fixtures");

const ID = "example-tool";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-trust-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "data");
    const tools = path.join(root, "tools");
    const directory = path.join(tools, ID);
    const implementation = path.join(directory, "index.cjs");
    const trustFile = path.join(data, "tool-trust.json");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(directory, { recursive: true });

    const original = 'throw new Error("Trust inspection must never execute implementation code.");';

    function manifest(schema = definition(), id = ID) {
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: schema
        }));
    }

    manifest();
    fs.writeFileSync(implementation, original);
    fs.writeFileSync(path.join(directory, "help.md"), "# Example\n\nTool documentation.");

    const config = createExtensionConfig(data);

    config.save({ tools });

    const store = createToolTrustStore(data);

    let confirmationCount = 0;
    let confirmation = async () => true;
    let canChange = true;

    function service(overrides = {}) {
        return createToolTrustService({
            config, store,
            async confirmApproval(observation) {
                confirmationCount++;

                return confirmation(observation);
            },
            assertCanChange() {
                if (!canChange) throw new Error("Application is busy.");
            },
            ...overrides
        });
    }

    return {
        root, data, tools, directory, implementation, trustFile, original,
        config, store, manifest, service,
        setConfirmation(value) { confirmation = value; },
        setCanChange(value) { canChange = value; },
        confirmations() { return confirmationCount; }
    };
}

async function approve(f, service = f.service()) {
    const result = await service.enable(ID);

    assert.equal(result.cancelled, false);
    assert.equal(result.record.state, "enabled");

    const observation = await service.inspect(ID);

    assert.equal(observation.status, "enabled");
    assert.deepEqual(observation.record, result.record);

    return observation;
}

function assertChanged(f) {
    const record = createToolTrustStore(f.data).get(ID);

    assert.equal(record.state, "changed");
    assert.equal(record.fingerprint, null);
    assert.equal(record.fingerprintVersion, null);

    return record;
}

test("Discovery and inspection never approve or execute a newly discovered tool", async t => {
    const f = fixture(t);
    const service = f.service();

    const observation = await service.inspect(ID);

    assert.equal(observation.status, "untrusted");
    assert.equal(observation.record, null);
    assert.equal(observation.candidate.status, "definition-ready");
    assert.match(observation.bundle.fingerprint, /^[0-9a-f]{64}$/);

    assert.equal(f.confirmations(), 0);
    assert.equal(f.store.get(ID), null);
    assert.equal(fs.existsSync(f.trustFile), false);
    assert.equal(await service.verifyAuthorization(observation.candidate, null), false);

    assert.ok(Object.isFrozen(observation));
    assert.ok(Object.isFrozen(observation.approval));
});

test("Explicit confirmation enables a fresh installation without requiring Review", async t => {
    const f = fixture(t);
    const service = f.service();
    const observation = await approve(f, service);

    assert.equal(f.confirmations(), 1);
    assert.equal(observation.record.root, f.tools);
    assert.equal(observation.record.directory, f.directory);
    assert.equal(observation.record.fingerprint, observation.bundle.fingerprint);

    const reopened = f.service();

    assert.equal(await reopened.verifyAuthorization(
        observation.candidate, observation.record
    ), true);

    assert.equal((await reopened.inspect(ID)).status, "enabled");
    assert.equal(f.confirmations(), 1);
});

test("Missing or declined confirmation never publishes approval", async t => {
    const f = fixture(t);

    await assert.rejects(f.service({ confirmApproval: undefined }).enable(ID),
        /explicit user approval/i);

    for (const response of [false, null, undefined, "true", { accepted: true }]) {
        f.setConfirmation(async () => response);

        assert.deepEqual(await f.service().enable(ID), {
            cancelled: true, record: null
        });

        assert.equal(f.store.get(ID), null);
    }
});

test("An observed content mismatch automatically revokes trust and restoring bytes cannot reactivate it", async t => {
    const f = fixture(t);
    const service = f.service();
    const initial = await approve(f, service);

    fs.writeFileSync(f.implementation, "module.exports = () => ({ ok: true });");

    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);

    const changed = assertChanged(f);

    fs.writeFileSync(f.implementation, f.original);

    const restored = await f.service().inspect(ID);

    assert.equal(restored.bundle.fingerprint, initial.bundle.fingerprint);
    assert.equal(restored.status, "changed");
    assert.deepEqual(restored.record, changed);

    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);

    const reapproved = await approve(f, service);

    assert.notEqual(reapproved.record.revision, initial.record.revision);
    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);
    assert.equal(await service.verifyAuthorization(reapproved.candidate, reapproved.record), true);
});

test("Adding a helper, removing it or changing documentation is subject to bundle identity", async t => {
    const f = fixture(t);
    const service = f.service();
    const initial = await approve(f, service);

    const helper = path.join(f.directory, "helper.cjs");

    fs.writeFileSync(helper, "module.exports = 42;");

    assert.equal((await service.inspect(ID)).status, "changed");
    assertChanged(f);

    const added = await approve(f, service);

    fs.unlinkSync(helper);

    assert.equal(await service.verifyAuthorization(added.candidate, added.record), false);
    assertChanged(f);

    const restored = await approve(f, service);

    assert.equal(restored.bundle.fingerprint, initial.bundle.fingerprint);

    fs.appendFileSync(path.join(f.directory, "help.md"), "\nUpdated documentation.");

    assert.equal((await service.inspect(ID)).status, "changed");
    assertChanged(f);
});

test("Manual disable clears approval and identical reapproval does not authorize stale executions", async t => {
    const f = fixture(t);
    const service = f.service();
    const initial = await approve(f, service);

    const disabled = service.disable(ID, {
        expectedRevision: initial.record.revision
    });

    assert.equal(disabled.state, "disabled");
    assert.equal(disabled.fingerprint, null);

    assert.equal((await service.inspect(ID)).status, "disabled");
    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);

    const replacement = await approve(f, service);

    assert.equal(replacement.bundle.fingerprint, initial.bundle.fingerprint);
    assert.notEqual(replacement.record.revision, initial.record.revision);
    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);

    assert.throws(() => service.disable(ID, {
        expectedRevision: initial.record.revision
    }), { code: "TRUST_RECORD_CHANGED" });
});

test("Moving a bundle invalidates the old installation even when its fingerprint is identical", async t => {
    const f = fixture(t);
    const service = f.service();
    const original = await approve(f, service);

    const moved = path.join(f.tools, "moved");

    fs.renameSync(f.directory, moved);

    const observation = await service.inspect(ID);

    assert.equal(observation.status, "changed");
    assert.equal(observation.approval.directory, moved);
    assert.equal(observation.approval.fingerprint, original.approval.fingerprint);
    assertChanged(f);

    assert.equal(await service.verifyAuthorization(original.candidate, original.record), false);

    fs.renameSync(moved, f.directory);

    assert.equal((await service.inspect(ID)).status, "changed");
});

test("Changing configured roots cannot transfer approval to a copied installation", async t => {
    const f = fixture(t);
    const service = f.service();
    const original = await approve(f, service);

    const other = path.join(f.root, "other-tools");

    fs.mkdirSync(other);
    fs.cpSync(f.directory, path.join(other, ID), { recursive: true });

    f.config.save({ tools: other });

    const observation = await service.inspect(ID);

    assert.equal(observation.status, "changed");
    assert.equal(observation.approval.root, other);
    assert.equal(observation.approval.fingerprint, original.approval.fingerprint);
    assertChanged(f);

    f.config.save({ tools: f.tools });

    assert.equal((await service.inspect(ID)).status, "changed");
});

test("Duplicate identities invalidate existing approval and resolving a conflict does not reactivate it", async t => {
    const f = fixture(t);
    const service = f.service();
    const original = await approve(f, service);

    const duplicate = path.join(f.tools, "duplicate");

    fs.cpSync(f.directory, duplicate, { recursive: true });

    assert.equal(await service.verifyAuthorization(original.candidate, original.record), false);

    const conflict = await service.inspect(ID);

    assert.equal(conflict.status, "unavailable");
    assert.equal(conflict.approval, null);
    assertChanged(f);

    await assert.rejects(service.enable(ID), /no unique, definition-ready/i);

    assert.equal(f.confirmations(), 1);

    // Remove only the test-created duplicate.
    fs.rmSync(duplicate, { recursive: true });

    assert.equal((await service.inspect(ID)).status, "changed");
});

test("Missing and invalid tool definitions cannot retain executable approval", async t => {
    const f = fixture(t);
    const service = f.service();

    const initial = await approve(f, service);

    fs.unlinkSync(f.implementation);

    assert.equal(await service.verifyAuthorization(initial.candidate, initial.record), false);
    assertChanged(f);

    fs.writeFileSync(f.implementation, f.original);

    assert.equal((await service.inspect(ID)).status, "changed");

    await approve(f, service);

    f.manifest(definition({ runtime: "unsupported-runtime" }));

    assert.equal((await service.inspect(ID)).status, "unavailable");
    assertChanged(f);

    await assert.rejects(service.enable(ID), /no unique, definition-ready/i);
});

test("Optional review binding accepts an unchanged observation and rejects a stale or invented one", async t => {
    const f = fixture(t);
    const service = f.service();

    const review = await service.inspect(ID);

    await assert.rejects(service.enable(ID, { review: { ...review } }),
        /reviewed tool version/i);

    fs.appendFileSync(f.implementation, "\n// Changed after Review.");

    await assert.rejects(service.enable(ID, { review }),
        /reviewed tool version/i);

    assert.equal(f.confirmations(), 0);
    assert.equal(f.store.get(ID), null);

    const currentReview = await service.inspect(ID);
    const result = await service.enable(ID, { review: currentReview });

    assert.equal(result.record.fingerprint, currentReview.approval.fingerprint);
    assert.equal(f.confirmations(), 1);
});

test("Changing a bundle while the confirmation dialog is open rejects approval", async t => {
    const f = fixture(t);
    const service = f.service();

    f.setConfirmation(async observation => {
        assert.equal(observation.status, "untrusted");

        fs.appendFileSync(f.implementation, "\n// Changed during confirmation.");

        return true;
    });

    await assert.rejects(service.enable(ID), /changed during approval/i);

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations(), 1);
});

test("A newer approval published during confirmation is never overwritten by the older decision", async t => {
    const f = fixture(t);
    const service = f.service();

    let newer;

    f.setConfirmation(async observation => {
        // Simulate another application instance publishing a decision
        // while the first instance is waiting for its native dialog.
        const other = createToolTrustStore(f.data);

        newer = other.approve(observation.approval, { expectedRevision: null });

        return true;
    });

    await assert.rejects(service.enable(ID), { code: "TRUST_RECORD_CHANGED" });

    assert.deepEqual(f.store.get(ID), newer);
});

test("Cancellation and application state changes cannot publish an approval after confirmation", async t => {
    const f = fixture(t);
    const service = f.service();
    const controller = new AbortController();

    f.setConfirmation(async () => {
        controller.abort(new Error("Approval cancelled."));

        return true;
    });

    await assert.rejects(service.enable(ID, {
        signal: controller.signal
    }), /approval cancelled/i);

    assert.equal(f.store.get(ID), null);

    f.setConfirmation(async () => {
        f.setCanChange(false);

        return true;
    });

    await assert.rejects(service.enable(ID), /application is busy/i);
    assert.equal(f.store.get(ID), null);
});

test("Cancelling verification does not itself revoke an unchanged approval", async t => {
    const f = fixture(t);
    const service = f.service();
    const original = await approve(f, service);

    const controller = new AbortController();

    let checks = 0;

    await assert.rejects(service.verifyAuthorization(original.candidate, original.record, {
        signal: controller.signal,
        checkpoint() {
            if (++checks === 5) controller.abort(new Error("Verification cancelled."));
        }
    }), /verification cancelled/i);

    assert.deepEqual(f.store.get(ID), original.record);

    assert.equal(await service.verifyAuthorization(original.candidate, original.record), true);
});

test("Failed persistent invalidation blocks verification and is retried even after bytes are restored", async t => {
    const f = fixture(t);
    const service = f.service();
    const original = await approve(f, service);

    fs.appendFileSync(f.implementation, "\n// Changed while trust storage is locked.");

    const release = acquireConfigLock(f.trustFile);

    try {
        await assert.rejects(service.verifyAuthorization(original.candidate, original.record),
            { code: "CONFIG_LOCK_BUSY" });

        assert.deepEqual(f.store.get(ID), original.record);

        fs.writeFileSync(f.implementation, f.original);

        await assert.rejects(service.verifyAuthorization(original.candidate, original.record),
            { code: "CONFIG_LOCK_BUSY" });
    } finally {
        release();
    }

    assert.equal(await service.verifyAuthorization(original.candidate, original.record), false);
    assertChanged(f);

    assert.equal((await f.service().inspect(ID)).status, "changed");
});

test("A candidate with a stale definition cannot execute using a newer approval", async t => {
    const f = fixture(t);
    const service = f.service();
    const initial = await approve(f, service);

    const schema = definition();

    schema.arguments.find(item => item.name === "count").default = 999;

    f.manifest(schema);

    assert.equal((await service.inspect(ID)).status, "changed");

    const updated = await approve(f, service);

    assert.equal(await service.verifyAuthorization(initial.candidate, updated.record), false);
    assert.equal(await service.verifyAuthorization(updated.candidate, updated.record), true);
});