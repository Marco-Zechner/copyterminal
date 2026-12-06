const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { acquireConfigLock } = require("../config-lock");
const { FINGERPRINT_VERSION, fingerprintToolBundle } = require("../extensions/tool-fingerprint");

const {
    TRUST_VERSION, MAX_TRUST_BYTES, MAX_TRUST_RECORDS, createToolTrustStore
} = require("../extensions/tool-trust-store");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-trust-store-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "application-data");
    const tools = path.join(root, "extensions", "tools");
    const file = path.join(data, "tool-trust.json");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(tools, { recursive: true });

    function approval(id = "example-tool", overrides = {}) {
        return {
            id,
            root: tools,
            directory: path.join(tools, id),
            fingerprintVersion: FINGERPRINT_VERSION,
            fingerprint: "a".repeat(64),
            ...overrides
        };
    }

    function writeConfiguration(value) {
        fs.mkdirSync(data, { recursive: true });

        fs.writeFileSync(file, typeof value === "string" || Buffer.isBuffer(value)
            ? value : JSON.stringify(value));
    }

    return {
        root, data, tools, file, approval, writeConfiguration,
        store: createToolTrustStore(data)
    };
}

function assertConflict(operation) {
    assert.throws(operation, { code: "TRUST_RECORD_CHANGED" });
}

function assertRevoked(record, state) {
    assert.equal(record.state, state);
    assert.equal(record.fingerprint, null);
    assert.equal(record.fingerprintVersion, null);
}

test("Missing trust storage represents untrusted tools without creating files", t => {
    const f = fixture(t);

    assert.deepEqual(f.store.load(), { version: TRUST_VERSION, records: [] });
    assert.equal(f.store.get("example-tool"), null);
    assert.equal(fs.existsSync(f.data), false);

    assert.ok(Object.isFrozen(f.store));
    assert.ok(Object.isFrozen(f.store.load()));
    assert.ok(Object.isFrozen(f.store.load().records));
});

test("An internal approval persists exact installation identity and approved fingerprint", t => {
    const f = fixture(t);
    const input = f.approval();

    const record = f.store.approve(input, { expectedRevision: null });

    assert.equal(record.state, "enabled");
    assert.equal(record.id, input.id);
    assert.equal(record.root, input.root);
    assert.equal(record.directory, input.directory);
    assert.equal(record.fingerprint, input.fingerprint);
    assert.equal(record.fingerprintVersion, FINGERPRINT_VERSION);

    assert.match(record.revision, /^[0-9a-f-]{36}$/);

    input.fingerprint = "b".repeat(64);

    const reopened = createToolTrustStore(f.data);

    assert.deepEqual(reopened.get(record.id), record);
    assert.deepEqual(reopened.load().records, [record]);

    assert.ok(Object.isFrozen(record));
    assert.ok(Object.isFrozen(reopened.get(record.id)));

    assert.deepEqual(JSON.parse(fs.readFileSync(f.file, "utf8")), {
        version: TRUST_VERSION, records: [record]
    });

    assert.equal(fs.existsSync(path.join(f.tools, "tool-trust.json")), false);
});

test("Approving another identity preserves existing trust decisions across instances", t => {
    const f = fixture(t);
    const second = createToolTrustStore(f.data);

    const b = f.store.approve(f.approval("beta-tool"), { expectedRevision: null });
    const a = second.approve(f.approval("alpha-tool"), { expectedRevision: null });

    assert.deepEqual(f.store.load().records, [a, b]);
    assert.deepEqual(second.get("beta-tool"), b);
});

test("Manual disable clears the fingerprint and requires explicit reapproval", t => {
    const f = fixture(t);
    const approved = f.store.approve(f.approval(), { expectedRevision: null });

    const disabled = f.store.revoke(approved.id, {
        expectedRevision: approved.revision, reason: "disabled"
    });

    assertRevoked(disabled, "disabled");
    assert.notEqual(disabled.revision, approved.revision);
    assert.equal(disabled.directory, approved.directory);

    const reopened = createToolTrustStore(f.data);

    assert.deepEqual(reopened.get(approved.id), disabled);
    assert.equal(fs.readFileSync(f.file, "utf8").includes(approved.fingerprint), false);

    assertConflict(() => reopened.approve(f.approval(), {
        expectedRevision: approved.revision
    }));

    const reapproved = reopened.approve(f.approval(), {
        expectedRevision: disabled.revision
    });

    assert.equal(reapproved.state, "enabled");
    assert.equal(reapproved.fingerprint, approved.fingerprint);
    assert.notEqual(reapproved.revision, approved.revision);
    assert.notEqual(reapproved.revision, disabled.revision);
});

test("Observed-change invalidation remains persistent after original bundle contents return", async t => {
    const f = fixture(t);
    const directory = f.approval().directory;

    fs.mkdirSync(directory);

    const implementation = path.join(directory, "index.cjs");

    fs.writeFileSync(implementation, "module.exports = 1;");

    const initial = await fingerprintToolBundle(directory);

    const approved = f.store.approve(f.approval("example-tool", {
        fingerprint: initial.fingerprint
    }), { expectedRevision: null });

    fs.writeFileSync(implementation, "module.exports = 2;");

    const modified = await fingerprintToolBundle(directory);

    assert.notEqual(modified.fingerprint, approved.fingerprint);

    // The future integrity service will perform this transition when
    // it observes the mismatch. Here we verify its persistent semantics.
    const changed = f.store.revoke(approved.id, {
        expectedRevision: approved.revision, reason: "changed"
    });

    assertRevoked(changed, "changed");

    fs.writeFileSync(implementation, "module.exports = 1;");

    const restored = await fingerprintToolBundle(directory);

    assert.equal(restored.fingerprint, initial.fingerprint);

    const reopened = createToolTrustStore(f.data);

    assert.deepEqual(reopened.get(approved.id), changed);
    assertRevoked(reopened.get(approved.id), "changed");
    assert.equal(fs.readFileSync(f.file, "utf8").includes(initial.fingerprint), false);
});

test("Stale approval and invalidation cannot overwrite a newer decision", t => {
    const f = fixture(t);
    const other = createToolTrustStore(f.data);

    const original = f.store.approve(f.approval(), { expectedRevision: null });

    const disabled = other.revoke(original.id, {
        expectedRevision: original.revision, reason: "disabled"
    });

    const latest = other.approve(f.approval("example-tool", {
        fingerprint: "b".repeat(64)
    }), { expectedRevision: disabled.revision });

    const bytes = fs.readFileSync(f.file);

    assertConflict(() => f.store.revoke(original.id, {
        expectedRevision: original.revision, reason: "changed"
    }));

    assertConflict(() => f.store.approve(f.approval(), {
        expectedRevision: original.revision
    }));

    assertConflict(() => f.store.approve(f.approval(), {
        expectedRevision: null
    }));

    assert.deepEqual(f.store.get(original.id), latest);
    assert.deepEqual(fs.readFileSync(f.file), bytes);
});

test("Repeated explicit approval creates a new revision even for identical content", t => {
    const f = fixture(t);

    const first = f.store.approve(f.approval(), { expectedRevision: null });

    const second = f.store.approve(f.approval(), {
        expectedRevision: first.revision
    });

    assert.equal(second.fingerprint, first.fingerprint);
    assert.notEqual(second.revision, first.revision);

    assertConflict(() => f.store.revoke(first.id, {
        expectedRevision: first.revision, reason: "changed"
    }));
});

test("Repeated revocations are stable and cannot misclassify manually disabled tools", t => {
    const f = fixture(t);

    assert.equal(f.store.revoke("example-tool", {
        expectedRevision: null, reason: "disabled"
    }), null);

    assert.equal(fs.existsSync(f.file), false);

    const approved = f.store.approve(f.approval(), { expectedRevision: null });

    const disabled = f.store.revoke(approved.id, {
        expectedRevision: approved.revision, reason: "disabled"
    });

    const bytes = fs.readFileSync(f.file);

    for (const reason of ["disabled", "changed"]) {
        assert.deepEqual(f.store.revoke(approved.id, {
            expectedRevision: disabled.revision, reason
        }), disabled);
    }

    assert.deepEqual(fs.readFileSync(f.file), bytes);
});

test("Identical fingerprints at different locations retain distinct installation identities", t => {
    const f = fixture(t);

    const original = f.store.approve(f.approval(), { expectedRevision: null });

    const directory = path.join(f.tools, "copied", "example-tool");

    const proposed = f.approval("example-tool", { directory });

    assert.equal(proposed.fingerprint, original.fingerprint);
    assert.notEqual(proposed.directory, original.directory);

    // Storage must not silently update the approved location.
    assert.deepEqual(f.store.get(original.id), original);

    // A replacement requires a deliberate approval transition.
    const replacement = f.store.approve(proposed, {
        expectedRevision: original.revision
    });

    assert.equal(replacement.directory, directory);
    assert.notEqual(replacement.revision, original.revision);
});

test("Malformed approvals and missing revision guards are rejected without publishing trust", t => {
    const f = fixture(t);
    const approval = f.approval();

    for (const candidate of [
        null,
        [],
        { ...approval, id: "Invalid-ID" },
        { ...approval, id: "echo" },
        { ...approval, root: "relative/path" },
        { ...approval, directory: f.data },
        { ...approval, directory: approval.directory + path.sep + ".." },
        { ...approval, fingerprint: "not-a-fingerprint" },
        { ...approval, fingerprintVersion: FINGERPRINT_VERSION + 1 },
        { ...approval, state: "enabled" }
    ]) {
        assert.throws(() => f.store.approve(candidate, { expectedRevision: null }));
    }

    assert.throws(() => f.store.approve(approval), /expected trust revision/i);

    assert.throws(() => f.store.approve(approval, {
        expectedRevision: "invalid-revision"
    }), /expected trust revision/i);

    assert.throws(() => f.store.revoke(approval.id, {
        expectedRevision: null, reason: "enabled"
    }), /revocation reason/i);

    assert.throws(() => createToolTrustStore("relative/path"), /absolute shared data directory/i);

    assert.equal(fs.existsSync(f.file), false);
});

test("Malformed or unsupported persistent trust records are never silently repaired", t => {
    const f = fixture(t);
    const approved = f.store.approve(f.approval(), { expectedRevision: null });

    const config = records => ({ version: TRUST_VERSION, records });

    const invalid = [
        "{",
        Buffer.from([255, 254, 253]),
        { version: TRUST_VERSION + 1, records: [] },
        { version: TRUST_VERSION, records: [], extra: true },
        config([approved, approved]),
        config([{ ...approved, revision: "invalid" }]),
        config([{ ...approved, id: "echo" }]),
        config([{ ...approved, state: "enabled", fingerprint: null }]),
        config([{ ...approved, state: "disabled" }]),
        config([{ ...approved, state: "unknown" }]),
        config([{ ...approved, directory: f.data }]),
        config([{ ...approved, extra: true }]),
        config(Array.from({ length: MAX_TRUST_RECORDS + 1 }, () => null))
    ];

    for (const value of invalid) {
        f.writeConfiguration(value);

        const before = fs.readFileSync(f.file);

        assert.throws(() => f.store.load(), /invalid tool-trust\.json/i);

        assert.throws(() => f.store.approve(f.approval("another-tool"), {
            expectedRevision: null
        }), /invalid tool-trust\.json/i);

        assert.deepEqual(fs.readFileSync(f.file), before);
    }
});

test("Oversized and non-regular trust storage fails closed", t => {
    const f = fixture(t);

    f.writeConfiguration(Buffer.alloc(MAX_TRUST_BYTES + 1, 120));

    assert.throws(() => f.store.load(), /byte limit/i);

    assert.throws(() => f.store.approve(f.approval(), {
        expectedRevision: null
    }), /byte limit/i);

    assert.equal(fs.statSync(f.file).size, MAX_TRUST_BYTES + 1);

    fs.unlinkSync(f.file);
    fs.mkdirSync(f.file);

    assert.throws(() => f.store.load(), /regular file/i);

    assert.throws(() => f.store.approve(f.approval(), {
        expectedRevision: null
    }), /regular file/i);

    assert.ok(fs.statSync(f.file).isDirectory());
});

test("A held configuration lock prevents trust modification and successful updates clean up", t => {
    const f = fixture(t);

    const approved = f.store.approve(f.approval(), { expectedRevision: null });

    const before = fs.readFileSync(f.file);
    const release = acquireConfigLock(f.file);

    try {
        assert.throws(() => f.store.revoke(approved.id, {
            expectedRevision: approved.revision, reason: "disabled"
        }), { code: "CONFIG_LOCK_BUSY" });

        assert.deepEqual(fs.readFileSync(f.file), before);
    } finally {
        release();
    }

    const disabled = f.store.revoke(approved.id, {
        expectedRevision: approved.revision, reason: "disabled"
    });

    assertRevoked(disabled, "disabled");

    assert.deepEqual(fs.readdirSync(f.data), ["tool-trust.json"]);
});