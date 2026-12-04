const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createFileClipboard, MAX_RUNS } = require("../file-clipboard");

function fixture(overrides = {}) {
    const reveals = [];
    const writes = [];
    const authorized = [];
    const validated = [];
    const owner = {};

    class ClipboardItem {
        constructor(data) {
            this.data = data;
        }
    }

    const store = createFileClipboard({
        clipboard: {
            async write(items) { writes.push(items); },
            async writeText(text) { writes.push(text); }
        },
        ClipboardItem,
        authorize(reference) { authorized.push(reference); },
        assertCopyAllowed() {},
        async validate(reference, { checkpoint }) {
            checkpoint();
            validated.push(reference);
        },
        showItemInFolder(filePath) { reveals.push(filePath); },
        ...overrides
    });

    function register(name = "Grüße # archive.zip", finished = true) {
        const root = path.resolve("project");
        const reference = Object.freeze({
            root,
            path: path.join(root, name),
            name,
            size: 186,
            sha256: "a".repeat(64),
            identity: Object.freeze({})
        });

        const run = store.begin(owner);
        const metadata = store.register(run, reference);

        if (finished) store.finish(run);

        return { reference, metadata, run };
    }

    return { store, owner, reveals, writes, authorized, validated, register };
}

test("Showing a file reveals only its validated registered path without changing the clipboard", async () => {
    const f = fixture();
    const { reference, metadata } = f.register();

    assert.deepEqual(f.reveals, []);

    assert.deepEqual(await f.store.showFile(f.owner, metadata.id), { ok: true });

    assert.deepEqual(f.reveals, [reference.path]);
    assert.deepEqual(f.authorized, [reference, reference]);
    assert.deepEqual(f.validated, [reference]);
    assert.deepEqual(f.writes, []);
    assert.equal(f.store.isBusy(), false);

    await f.store.copyFile(f.owner, metadata.id);

    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.reveals, [reference.path]);
});

test("File reveal requires an owned completed registration and rejects arbitrary paths", async () => {
    const f = fixture();
    const { metadata, run } = f.register("unfinished.zip", false);

    await assert.rejects(f.store.showFile(f.owner, metadata.id), /no longer available/);

    f.store.finish(run);

    await assert.rejects(f.store.showFile({}, metadata.id), /no longer available/);
    await assert.rejects(f.store.showFile(f.owner, metadata.path), /no longer available/);
    await assert.rejects(f.store.showFile(f.owner, "unknown"), /no longer available/);
    await assert.rejects(f.store.showFile(f.owner, null), /Invalid file registration identifier/);
    await assert.rejects(f.store.showFile(f.owner, { path: metadata.path }), /Invalid file registration identifier/);

    assert.deepEqual(f.reveals, []);
    assert.deepEqual(f.validated, []);
    assert.equal(f.store.isBusy(), false);
});

test("File reveal preserves historical registration identity and rejects evicted registrations", async () => {
    const f = fixture();
    const first = f.register("first.zip");
    const second = f.register("second.zip");

    await f.store.showFile(f.owner, first.metadata.id);
    await f.store.showFile(f.owner, second.metadata.id);

    assert.deepEqual(f.reveals, [first.reference.path, second.reference.path]);

    for (let i = 0; i < MAX_RUNS - 1; i++) {
        f.store.finish(f.store.begin(f.owner));
    }

    await assert.rejects(f.store.showFile(f.owner, first.metadata.id), /no longer available/);
    assert.equal(f.reveals.length, 2);
});

test("Invalid files, denied roots and busy applications cannot reveal a registered file", async () => {
    for (const overrides of [
        { async validate() { throw new Error("File changed"); } },
        { async validate() { throw new Error("File missing"); } },
        { authorize() { throw new Error("Root denied"); } },
        { assertCopyAllowed() { throw new Error("Application busy"); } }
    ]) {
        const f = fixture(overrides);
        const { metadata } = f.register();

        await assert.rejects(f.store.showFile(f.owner, metadata.id),
            /File changed|File missing|Root denied|Application busy/);

        assert.deepEqual(f.reveals, []);
        assert.deepEqual(f.writes, []);
        assert.equal(f.store.isBusy(), false);
    }
});

test("File reveal rechecks root permissions after asynchronous validation", async () => {
    let allowed = true;

    const f = fixture({
        authorize() {
            if (!allowed) throw new Error("Root permission revoked");
        },
        async validate() { allowed = false; }
    });

    const { metadata } = f.register();

    await assert.rejects(f.store.showFile(f.owner, metadata.id), /Root permission revoked/);

    assert.deepEqual(f.reveals, []);
    assert.equal(f.store.isBusy(), false);
});

test("Copy, reveal and text clipboard operations share one lock", async () => {
    let release;

    const f = fixture({
        validate: () => new Promise(resolve => { release = resolve; })
    });

    const { metadata } = f.register();
    const pending = f.store.showFile(f.owner, metadata.id);

    assert.equal(f.store.isBusy(), true);

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /in progress/);
    await assert.rejects(f.store.showFile(f.owner, metadata.id), /in progress/);
    await assert.rejects(f.store.copyText("output"), /in progress/);

    release();
    await pending;

    assert.equal(f.store.isBusy(), false);
    assert.equal(f.reveals.length, 1);

    const copying = f.store.copyFile(f.owner, metadata.id);

    await assert.rejects(f.store.showFile(f.owner, metadata.id), /in progress/);

    release();
    await copying;

    assert.equal(f.store.isBusy(), false);
    assert.equal(f.writes.length, 1);
});

test("File reveal rejects a registration removed during validation", async () => {
    let release;

    const f = fixture({
        validate: () => new Promise(resolve => { release = resolve; })
    });

    const { metadata, run } = f.register();
    const pending = f.store.showFile(f.owner, metadata.id);

    f.store.discard(run);

    release();

    await assert.rejects(pending, /no longer available/);

    assert.deepEqual(f.reveals, []);
    assert.equal(f.store.isBusy(), false);
});

test("Native reveal failures release the operation lock without destroying the registration", async () => {
    let fail = true;
    const revealed = [];

    const f = fixture({
        showItemInFolder(filePath) {
            if (fail) throw new Error("Native file manager unavailable");
            revealed.push(filePath);
        }
    });

    const { reference, metadata } = f.register();

    await assert.rejects(f.store.showFile(f.owner, metadata.id), /Native file manager unavailable/);

    assert.equal(f.store.isBusy(), false);

    fail = false;

    assert.deepEqual(await f.store.showFile(f.owner, metadata.id), { ok: true });
    assert.deepEqual(revealed, [reference.path]);
});

test("Unavailable native reveal support produces an explicit recoverable failure", async () => {
    const f = fixture({ showItemInFolder: undefined });
    const { metadata } = f.register();

    await assert.rejects(f.store.showFile(f.owner, metadata.id), /reveal is unavailable/);

    assert.equal(f.store.isBusy(), false);
    assert.deepEqual(await f.store.copyFile(f.owner, metadata.id), { ok: true });
});