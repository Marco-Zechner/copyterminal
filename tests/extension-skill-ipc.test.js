const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { registerSkillIpc } = require("../extensions/skill-ipc");
const { createSkillService } = require("../extensions/skill-service");
const { createExtensionConfig } = require("../extensions/config");

function fixture(service) {
    const handlers = new Map();
    const owner = { frame: {} };
    let idle = true;

    const ipc = registerSkillIpc({
        handle(channel, handler) {
            assert.equal(handlers.has(channel), false);
            handlers.set(channel, handler);
        }
    }, {
        service,
        authorizeSender: event => event?.owner === owner ? owner : null,
        assertIdle() {
            if (!idle) throw new Error("Application is busy.");
        }
    });

    function invoke(channel, request, event = { owner }) {
        return handlers.get(channel)(event, request);
    }

    return {
        handlers, owner, ipc, invoke,
        setIdle(value) { idle = value; }
    };
}

function deferred() {
    let resolve;

    const promise = new Promise(accept => { resolve = accept; });

    return { promise, resolve };
}

test("Manual Skills IPC registers only read-only operations and rejects unauthorized frames before retrieval", async () => {
    const calls = [];
    const service = Object.fromEntries(["list", "search", "get"].map(method => [
        method, async request => {
            calls.push([method, request]);
            return { method };
        }
    ]));
    const f = fixture(service);

    assert.deepEqual([...f.handlers.keys()], ["skills:list", "skills:search", "skills:get"]);

    const denied = await f.invoke("skills:get", { id: "example", lod: 0 }, { owner: { frame: {} } });

    assert.equal(denied.ok, false);
    assert.match(denied.error, /authorized main frame/i);
    assert.deepEqual(calls, []);

    const request = { id: "example", lod: 1 };

    assert.deepEqual(await f.invoke("skills:get", request), { ok: true, result: { method: "get" } });
    assert.deepEqual(calls, [["get", request]]);
    assert.equal(f.ipc.isBusy(), false);
});

test("Manual Skills retrieval rejects overlapping requests and busy application states", async () => {
    const gate = deferred();
    let calls = 0;

    const service = {
        async list() { calls++; return gate.promise; },
        async search() { calls++; return {}; },
        async get() { calls++; return {}; }
    };
    const f = fixture(service);

    f.setIdle(false);

    const busy = await f.invoke("skills:list", {});

    assert.equal(busy.ok, false);
    assert.match(busy.error, /application is busy/i);
    assert.equal(calls, 0);

    f.setIdle(true);

    const pending = f.invoke("skills:list", {});

    assert.equal(f.ipc.isBusy(), true);

    const overlapping = await f.invoke("skills:get", { id: "example", lod: 0 });

    assert.equal(overlapping.ok, false);
    assert.match(overlapping.error, /another manual skills retrieval/i);
    assert.equal(calls, 1);

    gate.resolve({ entries: [] });

    assert.deepEqual(await pending, { ok: true, result: { entries: [] } });
    assert.equal(f.ipc.isBusy(), false);
});

test("Late retrieval cannot publish into a replaced frame or newly busy application", async () => {
    let gate = deferred();

    const f = fixture({
        async list() { return gate.promise; },
        async search() { return gate.promise; },
        async get() { return gate.promise; }
    });

    const first = f.invoke("skills:get", { id: "example", lod: 0 });

    f.owner.frame = {};
    gate.resolve({ content: "STALE_FRAME_CONTENT" });

    const stale = await first;

    assert.equal(stale.ok, false);
    assert.match(stale.error, /frame changed/i);
    assert.equal(Object.hasOwn(stale, "result"), false);
    assert.equal(f.ipc.isBusy(), false);

    gate = deferred();

    const second = f.invoke("skills:get", { id: "example", lod: 0 });

    f.setIdle(false);
    gate.resolve({ content: "STALE_BUSY_CONTENT" });

    const busy = await second;

    assert.equal(busy.ok, false);
    assert.match(busy.error, /application is busy/i);
    assert.equal(Object.hasOwn(busy, "result"), false);
    assert.equal(f.ipc.isBusy(), false);
});

test("Service checkpoints reject stale frames during retrieval and release the IPC lock", async () => {
    let interrupted = false;
    let f;

    const service = {
        async list(request, { checkpoint }) {
            checkpoint();
            if (!interrupted) {
                interrupted = true;
                f.owner.frame = {};
            }
            checkpoint();
            return { entries: [] };
        },
        async search() { return {}; },
        async get() { return {}; }
    };

    f = fixture(service);

    const failed = await f.invoke("skills:list", {});

    assert.equal(failed.ok, false);
    assert.match(failed.error, /frame changed/i);
    assert.equal(f.ipc.isBusy(), false);

    const recovered = await f.invoke("skills:list", {});

    assert.deepEqual(recovered, { ok: true, result: { entries: [] } });
});

test("Manual Skills IPC uses the actual bounded retrieval service without executing associated files", async t => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-skill-ipc-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const directory = path.join(config.load().roots.skills, "example");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
        version: 1, kind: "skills", id: "example", definition: {}
    }));
    fs.writeFileSync(path.join(directory, "LOD2.md"), "Compact workflow.");
    fs.writeFileSync(path.join(directory, "LOD1.md"), "Intermediate workflow.");
    fs.writeFileSync(path.join(directory, "LOD0.md"), "Full instructions.\r\nGrüße 世界\r");
    fs.writeFileSync(path.join(directory, "index.cjs"), 'throw new Error("UNEXPECTED_EXECUTION");');

    const f = fixture(createSkillService({ config }));

    const listed = await f.invoke("skills:list", { limit: 1 });

    assert.equal(listed.ok, true, listed.error);
    assert.equal(listed.result.entries[0].description, "Compact workflow.");
    assert.doesNotMatch(JSON.stringify(listed), /Full instructions|Intermediate workflow/);

    const searched = await f.invoke("skills:search", { query: "compact" });

    assert.equal(searched.ok, true, searched.error);
    assert.equal(searched.result.total, 1);

    const loaded = await f.invoke("skills:get", { id: "example", lod: 0 });

    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.result.content, "Full instructions.\r\nGrüße 世界\r");
    assert.match(loaded.result.sha256, /^[0-9a-f]{64}$/);

    const invalid = await f.invoke("skills:get", { id: "example", lod: 0, path: root });

    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /unknown skill request argument/i);
    assert.equal(f.ipc.isBusy(), false);

    fs.writeFileSync(path.join(directory, "LOD0.md"), "Updated instructions.");

    const refreshed = await f.invoke("skills:get", { id: "example", lod: 0 });

    assert.equal(refreshed.ok, true);
    assert.notEqual(refreshed.result.sha256, loaded.result.sha256);
    assert.equal(refreshed.result.content, "Updated instructions.");
    assert.equal(loaded.result.content, "Full instructions.\r\nGrüße 世界\r");
});