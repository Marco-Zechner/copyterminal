const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { buildExtensionCatalog } = require("../extensions/catalog");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { createToolAuthoring, createStarterFiles } = require("../extensions/tool-authoring");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-authoring-"));
    const directory = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(directory);
    const root = config.load().roots.tools;

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function createRoot() {
        fs.mkdirSync(root, { recursive: true });
    }

    const authoring = createToolAuthoring({ config });

    function create(id = "example-tool", context = {}) {
        return authoring.createStarter({ id, expectedRoot: root }, context);
    }

    async function registry() {
        return buildToolRegistrySnapshot(await buildExtensionCatalog("tools", root));
    }

    return { directory, config, root, createRoot, authoring, create, registry };
}

test("Starter files use the supported dynamic definition and publish the manifest last", () => {
    const files = createStarterFiles("example-tool");

    assert.deepEqual(files.map(file => file.name), [
        "index.cjs", "help.md", "extension.json"
    ]);

    const manifest = JSON.parse(files.at(-1).content);

    assert.equal(manifest.id, "example-tool");
    assert.equal(manifest.kind, "tools");
    assert.equal(manifest.version, 1);
    assert.equal(manifest.definition.runtime, "node");
    assert.equal(manifest.definition.entrypoint, "index.cjs");
    assert.equal(manifest.definition.payload, "none");

    assert.ok(Object.isFrozen(files));
    assert.ok(files.every(Object.isFrozen));
});

test("Authoring creates a complete validated bundle without activating it", async t => {
    const f = fixture(t);

    f.createRoot();

    const result = await f.create();

    assert.equal(result.id, "example-tool");
    assert.equal(result.directory, path.join(f.root, "example-tool"));
    assert.equal(result.status, "definition-ready");

    assert.deepEqual(fs.readdirSync(result.directory).sort(), [
        "extension.json", "help.md", "index.cjs"
    ]);

    const registry = await f.registry();

    assert.equal(registry.entries.length, 1);
    assert.equal(registry.entries[0].status, "definition-ready");
    assert.equal(Object.hasOwn(registry.entries[0], "enabled"), false);
    assert.equal(Object.hasOwn(result, "enabled"), false);
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.files));

    assert.equal(fs.existsSync(path.join(f.directory, "allowed-roots.json")), false);
});

test("The generated implementation is a working CommonJS starter", async t => {
    const f = fixture(t);

    f.createRoot();

    const result = await f.create();
    const implementation = require(path.join(result.directory, "index.cjs"));

    // Explicit invocation of this test-created, application-owned fixture.
    assert.deepEqual(implementation({ args: { message: "Grüße 世界" } }), {
        ok: true,
        output: "Grüße 世界\n"
    });
});

test("Authoring never implicitly creates a missing configured storage root", async t => {
    const f = fixture(t);

    assert.equal(fs.existsSync(f.root), false);

    await assert.rejects(f.create());

    assert.equal(fs.existsSync(f.root), false);
    assert.equal(fs.existsSync(path.join(f.directory, "extension-settings.json")), false);
});

test("Invalid and reserved IDs are rejected without creating directories", async t => {
    const f = fixture(t);

    f.createRoot();

    for (const id of [
        "", "../outside", "nested/tool", "nested\\tool",
        "UPPERCASE", "with spaces", "a--b", "x".repeat(65),
        "echo", "section", "compression", "text", "unknown",
        "constructor", "prototype", "con", "com1", "nul"
    ]) {
        await assert.rejects(f.create(id), /Invalid tool ID|reserved|portable directory/);
    }

    assert.deepEqual(fs.readdirSync(f.root), []);
    assert.equal(fs.existsSync(path.join(path.dirname(f.root), "outside")), false);
});

test("Existing directories and files are never overwritten by starter creation", async t => {
    const f = fixture(t);

    f.createRoot();

    const existing = path.join(f.root, "existing");
    const occupied = path.join(f.root, "occupied");

    fs.mkdirSync(existing);
    fs.writeFileSync(path.join(existing, "index.cjs"), "original implementation");
    fs.writeFileSync(occupied, "ordinary file");

    await assert.rejects(f.create("existing"));
    await assert.rejects(f.create("occupied"));

    assert.deepEqual(fs.readdirSync(existing), ["index.cjs"]);
    assert.equal(fs.readFileSync(path.join(existing, "index.cjs"), "utf8"), "original implementation");
    assert.equal(fs.readFileSync(occupied, "utf8"), "ordinary file");
});

test("A duplicate ID in an organizational subdirectory prevents creating another tool", async t => {
    const f = fixture(t);

    f.createRoot();

    const first = await f.create();
    const organization = path.join(f.root, "organization");

    fs.mkdirSync(organization);
    fs.renameSync(first.directory, path.join(organization, first.id));

    await assert.rejects(f.create(), /already exists/);

    assert.equal(fs.existsSync(first.directory), false);

    const registry = await f.registry();

    assert.equal(registry.entries.length, 1);
    assert.equal(registry.entries[0].status, "definition-ready");
});

test("Repeated and concurrent creation cannot replace a previously created tool", async t => {
    const f = fixture(t);

    f.createRoot();

    const outcomes = await Promise.allSettled([f.create(), f.create()]);

    assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(item => item.status === "rejected").length, 1);

    const registry = await f.registry();

    assert.equal(registry.entries.length, 1);
    assert.equal(registry.entries[0].status, "definition-ready");

    await assert.rejects(f.create(), /already exists/);
});

test("A stale expected root cannot redirect creation to another configured location", async t => {
    const f = fixture(t);

    f.createRoot();

    const alternative = path.join(f.directory, "alternative");

    fs.mkdirSync(alternative);

    f.config.save({ tools: alternative });

    await assert.rejects(f.create(), /Tools root changed/);

    assert.deepEqual(fs.readdirSync(f.root), []);
    assert.deepEqual(fs.readdirSync(alternative), []);
});

test("A custom Tools root receives new bundles independently of other extension roots", async t => {
    const f = fixture(t);
    const alternative = path.join(f.directory, "custom-tools");

    fs.mkdirSync(alternative);
    f.config.save({ tools: alternative });

    const current = f.config.load();
    const result = await f.authoring.createStarter({
        id: "custom-tool",
        expectedRoot: current.roots.tools
    });

    assert.equal(result.directory, path.join(current.roots.tools, "custom-tool"));
    assert.equal(fs.existsSync(f.root), false);
    assert.equal(fs.existsSync(current.roots.skills), false);
    assert.equal(fs.existsSync(current.roots.reminders), false);
});

test("Redirected storage directories cannot receive starter files", async t => {
    const f = fixture(t);
    const target = path.join(f.directory, "other-directory");

    fs.mkdirSync(target);
    fs.mkdirSync(path.dirname(f.root), { recursive: true });

    fs.symlinkSync(target, f.root, process.platform === "win32" ? "junction" : "dir");

    await assert.rejects(f.create());

    assert.deepEqual(fs.readdirSync(target), []);
});

test("An invalid storage container prevents creation", async t => {
    const f = fixture(t);

    f.createRoot();

    const marker = path.join(f.root, "extension.json");

    fs.writeFileSync(marker, "{}");

    await assert.rejects(f.create(), /unavailable or incomplete/);

    assert.deepEqual(fs.readdirSync(f.root), ["extension.json"]);
    assert.equal(fs.readFileSync(marker, "utf8"), "{}");
});

test("Cancellation before creation leaves the configured root unchanged", async t => {
    const f = fixture(t);

    f.createRoot();

    const controller = new AbortController();

    controller.abort();

    await assert.rejects(f.create("cancelled-tool", {
        signal: controller.signal
    }));

    assert.deepEqual(fs.readdirSync(f.root), []);
});

test("Interrupted creation reports retained files without publishing an incomplete manifest", async t => {
    const f = fixture(t);

    f.createRoot();

    const controller = new AbortController();
    const directory = path.join(f.root, "interrupted-tool");

    await assert.rejects(f.create("interrupted-tool", {
        signal: controller.signal,
        checkpoint() {
            if (fs.existsSync(path.join(directory, "index.cjs"))) {
                controller.abort();
            }
        }
    }), /Inspect the retained directory/);

    assert.equal(fs.existsSync(path.join(directory, "index.cjs")), true);
    assert.equal(fs.existsSync(path.join(directory, "extension.json")), false);

    const registry = await f.registry();

    assert.deepEqual(registry.entries, []);
});

test("Invalid authoring requests cannot introduce arbitrary paths or additional capabilities", async t => {
    const f = fixture(t);

    f.createRoot();

    for (const request of [
        null,
        {},
        { id: "example-tool" },
        { id: "example-tool", expectedRoot: "." },
        { id: "example-tool", expectedRoot: f.root, activate: true },
        { id: "example-tool", expectedRoot: f.root, directory: f.directory }
    ]) {
        await assert.rejects(f.authoring.createStarter(request));
    }

    assert.deepEqual(fs.readdirSync(f.root), []);
});