const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const { createFileClipboard, MAX_RUNS } = require("../file-clipboard");

function reference(name = "test archive # ä.zip") {
    const root = path.resolve("project");

    return Object.freeze({
        root,
        path: path.join(root, name),
        name,
        size: 186,
        sha256: "a".repeat(64),
        identity: Object.freeze({})
    });
}

function fixture(options = {}) {
    const writes = [];
    const validated = [];
    const authorized = [];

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
        authorize(ref) { authorized.push(ref); },
        assertCopyAllowed() {},
        async validate(ref, { checkpoint }) {
            checkpoint();
            validated.push(ref);
            return ref;
        },
        ...options
    });

    const owner = {};

    function register(ref = reference()) {
        const run = store.begin(owner);
        const metadata = store.register(run, ref);

        return { run, metadata, ref };
    }

    return { store, owner, writes, validated, authorized, register };
}

test("registration and completion do not change the clipboard", () => {
    const f = fixture();
    const { run, metadata, ref } = f.register();

    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.validated, []);
    assert.deepEqual(f.authorized, []);

    assert.equal(f.store.finish(run), metadata);
    assert.deepEqual(f.writes, []);

    assert.equal(metadata.name, ref.name);
    assert.equal(metadata.path, ref.path);
    assert.equal(metadata.size, ref.size);
    assert.equal(metadata.sha256, ref.sha256);
    assert.equal(metadata.identity, undefined);
    assert.equal(metadata.root, undefined);
    assert.ok(Object.isFrozen(metadata));
});

test("explicit copying validates and publishes an encoded file URL", async () => {
    const f = fixture();
    const { run, metadata, ref } = f.register();

    f.store.finish(run);

    assert.deepEqual(await f.store.copyFile(f.owner, metadata.id), { ok: true });

    assert.deepEqual(f.validated, [ref]);
    assert.deepEqual(f.authorized, [ref, ref]);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].length, 1);
    assert.deepEqual(f.writes[0][0].data, {
        "text/uri-list": pathToFileURL(ref.path).href + "\r\n"
    });
});

test("only the original owner can copy a completed registration", async () => {
    const f = fixture();
    const { run, metadata } = f.register();

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /no longer available/);

    f.store.finish(run);

    await assert.rejects(f.store.copyFile({}, metadata.id), /no longer available/);
    await assert.rejects(f.store.copyFile(f.owner, "unknown"), /no longer available/);
    await assert.rejects(f.store.copyFile(f.owner, {}), /Invalid file registration identifier/);
    await assert.rejects(f.store.copyFile(f.owner, metadata.path), /no longer available/);

    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.validated, []);
});

test("latest successful registration replaces the previous registration", async () => {
    const f = fixture();
    const { run, metadata: first } = f.register(reference("first.zip"));

    const second = f.store.register(run, reference("second.zip"));

    assert.notEqual(first.id, second.id);
    assert.equal(f.store.finish(run), second);

    await assert.rejects(f.store.copyFile(f.owner, first.id), /no longer available/);
    await f.store.copyFile(f.owner, second.id);

    assert.equal(f.validated[0].name, "second.zip");
});

test("registration cannot be changed after execution finishes or is discarded", async () => {
    const f = fixture();
    const { run, metadata } = f.register();

    f.store.finish(run);

    assert.throws(() => f.store.register(run, reference()), /no longer belongs/);

    const next = f.register();

    f.store.discard(next.run);

    assert.throws(() => f.store.register(next.run, reference()), /no longer belongs/);
    await assert.rejects(f.store.copyFile(f.owner, next.metadata.id), /no longer available/);

    await f.store.copyFile(f.owner, metadata.id);

    assert.equal(f.writes.length, 1);
});

test("history registrations expire after five retained execution slots", async () => {
    const f = fixture();
    const { run, metadata } = f.register();

    f.store.finish(run);

    for (let i = 0; i < MAX_RUNS - 1; i++) {
        const empty = f.store.begin(f.owner);
        assert.equal(f.store.finish(empty), null);
    }

    await f.store.copyFile(f.owner, metadata.id);

    f.store.finish(f.store.begin(f.owner));

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /no longer available/);

    assert.equal(f.writes.length, 1);
});

test("separate registries never share registration capabilities", async () => {
    const first = fixture();
    const second = fixture();
    const { run, metadata } = first.register();

    first.store.finish(run);

    await assert.rejects(
        second.store.copyFile(first.owner, metadata.id),
        /no longer available/
    );

    assert.deepEqual(second.writes, []);
});

test("invalid files and authorization failures leave the clipboard untouched", async () => {
    for (const options of [
        { async validate() { throw new Error("File changed"); } },
        { authorize() { throw new Error("Root denied"); } },
        { assertCopyAllowed() { throw new Error("Application busy"); } }
    ]) {
        const f = fixture(options);
        const { run, metadata } = f.register();

        f.store.finish(run);

        await assert.rejects(
            f.store.copyFile(f.owner, metadata.id),
            /File changed|Root denied|Application busy/
        );

        assert.deepEqual(f.writes, []);
        assert.equal(f.store.isBusy(), false);
    }
});

test("revoked permission during validation prevents clipboard publication", async () => {
    let allowed = true;

    const f = fixture({
        authorize() {
            if (!allowed) throw new Error("Root permission revoked");
        },
        async validate() { allowed = false; }
    });

    const { run, metadata } = f.register();

    f.store.finish(run);

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /Root permission revoked/);

    assert.deepEqual(f.writes, []);
    assert.equal(f.store.isBusy(), false);
});

test("clipboard operations cannot overlap and the lock is released on settlement", async () => {
    let release;

    const f = fixture({
        validate: () => new Promise(resolve => { release = resolve; })
    });

    const { run, metadata } = f.register();

    f.store.finish(run);

    const pending = f.store.copyFile(f.owner, metadata.id);

    assert.equal(f.store.isBusy(), true);

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /in progress/);
    await assert.rejects(f.store.copyText("other text"), /in progress/);

    release();

    await pending;

    assert.equal(f.store.isBusy(), false);
    assert.deepEqual(await f.store.copyText("ordinary output"), { ok: true });

    assert.equal(f.writes.length, 2);
    assert.equal(f.writes[1], "ordinary output");
});

test("native clipboard write failures propagate and release the lock", async () => {
    const f = fixture({
        clipboard: {
            async write() { throw new Error("Clipboard unavailable"); },
            async writeText() { throw new Error("Text clipboard unavailable"); }
        }
    });

    const { run, metadata } = f.register();

    f.store.finish(run);

    await assert.rejects(f.store.copyFile(f.owner, metadata.id), /Clipboard unavailable/);
    assert.equal(f.store.isBusy(), false);

    await assert.rejects(f.store.copyText("ordinary output"), /Text clipboard unavailable/);
    assert.equal(f.store.isBusy(), false);
});

test("text copying waits for asynchronous clipboard completion", async () => {
    let release;
    let completed = false;

    const f = fixture({
        clipboard: {
            writeText: () => new Promise(resolve => { release = resolve; })
        }
    });

    const pending = f.store.copyText("ordinary output").then(() => { completed = true; });

    assert.equal(f.store.isBusy(), true);
    assert.equal(completed, false);

    release();

    await pending;

    assert.equal(completed, true);
    assert.equal(f.store.isBusy(), false);
});