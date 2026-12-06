const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { fingerprintToolBundle } = require("../extensions/tool-fingerprint");
const { SOURCE_CHANGED, stageApprovedToolBundle } = require("../extensions/tool-stage");

async function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-stage-test-"));
    const root = fs.realpathSync.native(temporary);
    const directory = path.join(root, "installed");
    const staging = path.join(root, "staging");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(directory);
    fs.mkdirSync(staging);
    fs.mkdirSync(path.join(directory, "helpers", "empty-directory"), { recursive: true });

    const implementation = path.join(directory, "index.cjs");
    const helper = path.join(directory, "helpers", "helper.cjs");

    fs.writeFileSync(implementation, 'module.exports = () => require("./helpers/helper.cjs");');
    fs.writeFileSync(helper, 'module.exports = "original";');
    fs.writeFileSync(path.join(directory, ".hidden"), "hidden");
    fs.writeFileSync(path.join(directory, "empty.txt"), "");
    fs.writeFileSync(path.join(directory, "binary.bin"), Buffer.from([0, 255, 128, 10]));

    if (process.platform !== "win32") fs.chmodSync(implementation, 0o751);

    const bundle = await fingerprintToolBundle(directory);

    const approval = Object.freeze({
        id: "example-tool",
        root,
        directory,
        state: "enabled",
        fingerprintVersion: bundle.version,
        fingerprint: bundle.fingerprint
    });

    return { root, directory, staging, implementation, helper, bundle, approval };
}

test("Execution staging retains the complete approved inventory and independent file contents", async t => {
    const f = await fixture(t);
    const staged = await stageApprovedToolBundle(f.approval, { temporaryParent: f.staging });

    try {
        assert.notEqual(staged.directory, f.directory);
        assert.equal(path.dirname(staged.directory), f.staging);
        assert.equal(staged.fingerprint, f.bundle.fingerprint);
        assert.ok(Object.isFrozen(staged));

        const observed = await fingerprintToolBundle(staged.directory);

        assert.equal(observed.fingerprint, f.bundle.fingerprint);
        assert.deepEqual(observed.entries, f.bundle.entries);

        fs.writeFileSync(f.helper, 'module.exports = "modified";');

        const original = require(path.join(staged.directory, "index.cjs"));

        assert.equal(original(), "original");
        assert.equal(fs.readFileSync(f.helper, "utf8"), 'module.exports = "modified";');
        assert.equal((await fingerprintToolBundle(staged.directory)).fingerprint, f.bundle.fingerprint);
    } finally {
        await staged.release();
    }

    assert.deepEqual(fs.readdirSync(f.staging), []);
    assert.ok(fs.existsSync(f.directory));

    await staged.release();

    assert.deepEqual(fs.readdirSync(f.staging), []);
});

test("An already changed installed bundle is rejected without creating an execution copy", async t => {
    const f = await fixture(t);

    fs.appendFileSync(f.helper, "\n// Changed.");

    await assert.rejects(stageApprovedToolBundle(f.approval, {
        temporaryParent: f.staging
    }), { code: SOURCE_CHANGED });

    assert.deepEqual(fs.readdirSync(f.staging), []);
});

test("A same-size source edit during staging is detected and the incomplete copy is removed", async t => {
    const f = await fixture(t);
    let modified = false;

    await assert.rejects(stageApprovedToolBundle(f.approval, {
        temporaryParent: f.staging,
        checkpoint() {
            if (!modified && fs.readdirSync(f.staging).length > 0) {
                modified = true;
                fs.writeFileSync(f.helper, 'module.exports = "replaced";');
            }
        }
    }), { code: SOURCE_CHANGED });

    assert.equal(modified, true);
    assert.deepEqual(fs.readdirSync(f.staging), []);
    assert.equal(fs.readFileSync(f.helper, "utf8"), 'module.exports = "replaced";');
});

test("Cancellation before and during staging never publishes an execution copy", async t => {
    const f = await fixture(t);

    const before = new AbortController();
    before.abort(new Error("Cancelled before staging."));

    await assert.rejects(stageApprovedToolBundle(f.approval, {
        temporaryParent: f.staging,
        signal: before.signal
    }), /cancelled before staging/i);

    assert.deepEqual(fs.readdirSync(f.staging), []);

    const during = new AbortController();

    await assert.rejects(stageApprovedToolBundle(f.approval, {
        temporaryParent: f.staging,
        signal: during.signal,
        checkpoint() {
            if (fs.readdirSync(f.staging).length > 0) {
                during.abort(new Error("Cancelled during staging."));
            }
        }
    }), error => /cancelled during staging/i.test(error.message) && error.code !== SOURCE_CHANGED);

    assert.deepEqual(fs.readdirSync(f.staging), []);
    assert.ok(fs.existsSync(f.directory));
});

test("Concurrent invocation copies are independent and cleanup is limited to the owned directory", async t => {
    const f = await fixture(t);

    const sentinel = path.join(f.staging, "unrelated.txt");
    fs.writeFileSync(sentinel, "preserve");

    const first = await stageApprovedToolBundle(f.approval, { temporaryParent: f.staging });
    let second;

    try {
        second = await stageApprovedToolBundle(f.approval, { temporaryParent: f.staging });

        assert.notEqual(first.directory, second.directory);

        await Promise.all([first.release(), first.release()]);

        assert.equal(fs.existsSync(first.directory), false);
        assert.equal(fs.existsSync(second.directory), true);
        assert.equal(fs.readFileSync(sentinel, "utf8"), "preserve");
        assert.equal((await fingerprintToolBundle(second.directory)).fingerprint, f.bundle.fingerprint);
    } finally {
        await first.release();
        await second?.release();
    }

    assert.deepEqual(fs.readdirSync(f.staging), ["unrelated.txt"]);
});

test("Staging rejects unapproved or malformed identities before filesystem work", async t => {
    const f = await fixture(t);

    for (const invalid of [
        null,
        { ...f.approval, state: "disabled" },
        { ...f.approval, fingerprint: null },
        { ...f.approval, fingerprintVersion: 999 },
        { ...f.approval, directory: "../relative" }
    ]) {
        await assert.rejects(stageApprovedToolBundle(invalid, {
            temporaryParent: f.staging
        }), /requires an approved bundle identity/i);
    }

    assert.deepEqual(fs.readdirSync(f.staging), []);
});