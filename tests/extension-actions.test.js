const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { EXTENSION_KINDS, createExtensionConfig } = require("../extensions/config");
const { buildExtensionCatalog } = require("../extensions/catalog");
const { createExtensionActions, registerExtensionIpc } = require("../extensions/actions");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-actions-"));
    const directory = fs.realpathSync.native(temporary);
    const data = path.join(directory, "app-data");
    const config = createExtensionConfig(data);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function folder(name) {
        const location = path.join(directory, name);
        fs.mkdirSync(location, { recursive: true });
        return fs.realpathSync.native(location);
    }

    function tool(root, relativePath, id) {
        const location = path.join(root, relativePath);
        fs.mkdirSync(location, { recursive: true });

        fs.writeFileSync(path.join(location, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: {}
        }));

        fs.writeFileSync(path.join(location, "help.md"), "# Example");

        return location;
    }

    function service(options = {}) {
        return createExtensionActions({
            config,
            chooseDirectory: async () => null,
            ...options
        });
    }

    return { directory, data, config, folder, tool, service };
}

test("Management loads all configured catalogs without creating missing roots", async t => {
    const f = fixture(t);
    const actions = f.service();

    const result = await actions.load();

    assert.deepEqual(Object.keys(result.catalogs), EXTENSION_KINDS);
    assert.deepEqual(result.settings, f.config.load());

    for (const kind of EXTENSION_KINDS) {
        const catalog = result.catalogs[kind];

        assert.equal(catalog.status, "missing");
        assert.equal(catalog.complete, true);
        assert.equal(catalog.root, result.settings.roots[kind]);
        assert.deepEqual(catalog.entries, []);
    }

    assert.equal(fs.existsSync(f.data), false);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.catalogs), true);
});

test("Choosing an extension root uses the native picker result and preserves other roots", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");
    const skills = f.folder("skills");

    f.config.save({ skills });

    const calls = [];
    const original = f.config.load();

    const actions = f.service({
        chooseDirectory: async (kind, current) => {
            calls.push([kind, current]);
            return tools;
        }
    });

    const result = await actions.chooseRoot("tools");

    assert.deepEqual(calls, [["tools", original.roots.tools]]);
    assert.equal(result.cancelled, false);
    assert.equal(result.settings.roots.tools, tools);
    assert.equal(result.settings.roots.skills, skills);
    assert.equal(result.settings.roots.reminders, original.roots.reminders);
    assert.deepEqual(createExtensionConfig(f.data).load(), result.settings);
});

test("Cancelling directory selection does not modify persistent configuration", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");

    f.config.save({ tools });

    const file = path.join(f.data, "extension-settings.json");
    const original = fs.readFileSync(file);

    const result = await f.service().chooseRoot("tools");

    assert.equal(result.cancelled, true);
    assert.equal(result.settings.roots.tools, tools);
    assert.deepEqual(fs.readFileSync(file), original);
});

test("Resetting a location restores its default without deleting existing extensions", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");
    const location = f.tool(tools, "example", "example");

    f.config.save({ tools });

    const result = await f.service().resetRoot("tools");

    assert.equal(result.settings.overrides.tools, null);
    assert.equal(result.settings.roots.tools, result.settings.defaults.tools);
    assert.equal(fs.existsSync(path.join(location, "help.md")), true);
    assert.equal(fs.existsSync(result.settings.roots.tools), false);
});

test("Refreshing catalogs observes creation, modification and removal without restarting", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");

    f.config.save({ tools });

    const actions = f.service();
    const initial = await actions.load();

    assert.deepEqual(initial.catalogs.tools.entries, []);

    const location = f.tool(tools, "example", "example");
    const created = await actions.load();

    assert.equal(created.catalogs.tools.entries[0].identity, "tools:example");
    assert.equal(created.catalogs.tools.entries[0].status, "metadata-ready");

    fs.writeFileSync(path.join(location, "extension.json"), "{broken");

    const broken = await actions.load();

    assert.equal(broken.catalogs.tools.entries[0].status, "invalid");

    fs.rmSync(location, { recursive: true });

    const removed = await actions.load();

    assert.deepEqual(removed.catalogs.tools.entries, []);
    assert.deepEqual(initial.catalogs.tools.entries, []);
    assert.equal(created.catalogs.tools.entries[0].status, "metadata-ready");
});

test("Unknown extension kinds are rejected before invoking directory selection", async t => {
    const f = fixture(t);
    let pickerCalls = 0;

    const actions = f.service({
        chooseDirectory: async () => {
            pickerCalls++;
            return f.directory;
        }
    });

    for (const kind of ["unknown", "../tools", null, undefined]) {
        await assert.rejects(actions.chooseRoot(kind), /Unknown extension kind/);
        await assert.rejects(actions.resetRoot(kind), /Unknown extension kind/);
    }

    assert.equal(pickerCalls, 0);
    assert.equal(fs.existsSync(f.data), false);
});

test("An invalid selected directory is rejected without modifying configuration", async t => {
    const f = fixture(t);

    const actions = f.service({
        chooseDirectory: async () => path.join(f.directory, "missing")
    });

    await assert.rejects(actions.chooseRoot("tools"), /does not exist/);
    assert.equal(fs.existsSync(f.data), false);
});

test("Location changes are rejected while the application disallows configuration changes", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");
    let blocked = true;
    let pickerCalls = 0;

    const actions = f.service({
        assertCanChange() {
            if (blocked) throw new Error("Application is busy.");
        },
        chooseDirectory: async () => {
            pickerCalls++;
            return tools;
        }
    });

    await assert.rejects(actions.chooseRoot("tools"), /Application is busy/);
    await assert.rejects(actions.resetRoot("tools"), /Application is busy/);

    assert.equal(pickerCalls, 0);
    assert.equal(fs.existsSync(f.data), false);

    blocked = false;

    assert.equal((await actions.chooseRoot("tools")).settings.roots.tools, tools);
});

test("Location selection rechecks application state after the picker closes", async t => {
    const f = fixture(t);
    const tools = f.folder("tools");
    let blocked = false;

    const actions = f.service({
        assertCanChange() {
            if (blocked) throw new Error("Application became busy.");
        },
        chooseDirectory: async () => {
            blocked = true;
            return tools;
        }
    });

    await assert.rejects(actions.chooseRoot("tools"), /Application became busy/);

    assert.equal(fs.existsSync(f.data), false);

    blocked = false;

    await actions.resetRoot("tools");
});

test("Concurrent location operations are rejected and the operation lock is released", async t => {
    const f = fixture(t);
    let finishSelection;

    const actions = f.service({
        chooseDirectory: () => new Promise(resolve => {
            finishSelection = resolve;
        })
    });

    const pending = actions.chooseRoot("tools");

    await assert.rejects(actions.chooseRoot("skills"), /Another extension location operation/);
    await assert.rejects(actions.resetRoot("reminders"), /Another extension location operation/);

    finishSelection(null);

    assert.equal((await pending).cancelled, true);
    assert.equal((await actions.resetRoot("tools")).settings.overrides.tools, null);
});

test("Catalog results are rejected when another instance changes the configured roots during discovery", async t => {
    const f = fixture(t);
    const first = f.folder("first");
    const second = f.folder("second");

    f.config.save({ tools: first });

    let changed = false;

    const actions = f.service({
        async buildCatalog(kind, root) {
            const catalog = await buildExtensionCatalog(kind, root);

            if (kind === "tools" && !changed) {
                changed = true;
                createExtensionConfig(f.data).save({ tools: second });
            }

            return catalog;
        }
    });

    await assert.rejects(actions.load(), /locations changed during discovery/);

    const refreshed = await actions.load();

    assert.equal(refreshed.settings.roots.tools, second);
    assert.equal(refreshed.catalogs.tools.root, second);
});

test("Explicit folder creation creates only the selected configured root", async t => {
    const f = fixture(t);
    const actions = f.service();

    const initial = f.config.load();
    const result = await actions.createRoot("tools");

    assert.equal(result.settings.roots.tools, initial.roots.tools);
    assert.equal(fs.statSync(initial.roots.tools).isDirectory(), true);
    assert.equal(fs.existsSync(initial.roots.skills), false);
    assert.equal(fs.existsSync(initial.roots.reminders), false);
    assert.equal(fs.existsSync(path.join(f.data, "extension-settings.json")), false);

    const artifact = path.join(initial.roots.tools, "keep.txt");
    fs.writeFileSync(artifact, "keep");

    await actions.createRoot("tools");

    assert.equal(fs.readFileSync(artifact, "utf8"), "keep");
    assert.equal((await actions.load()).catalogs.tools.status, "ready");
});

test("Explicit folder creation rejects unknown kinds and blocked operations", async t => {
    const f = fixture(t);
    const actions = f.service({
        assertCanChange() {
            throw new Error("Application is busy.");
        }
    });

    await assert.rejects(actions.createRoot("unknown"), /Unknown extension kind/);
    await assert.rejects(actions.createRoot("tools"), /Application is busy/);
    assert.equal(fs.existsSync(f.data), false);
});

test("Explicit folder creation does not replace an existing ordinary file", async t => {
    const f = fixture(t);
    const directory = f.config.load().roots.tools;

    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.writeFileSync(directory, "preserve this file");

    await assert.rejects(f.service().createRoot("tools"));

    assert.equal(fs.readFileSync(directory, "utf8"), "preserve this file");
});

test("Explicit folder creation rejects an existing directory junction", async t => {
    const f = fixture(t);
    const directory = f.config.load().roots.tools;
    const target = f.folder("external");

    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.symlinkSync(target, directory, process.platform === "win32" ? "junction" : "dir");

    await assert.rejects(f.service().createRoot("tools"), /ordinary directory/);

    assert.deepEqual(fs.readdirSync(target), []);
});

test("Extension IPC exposes only the intended management operations and reports failures", async t => {
    const f = fixture(t);
    const handlers = new Map();

    registerExtensionIpc({
        handle(channel, handler) {
            assert.equal(handlers.has(channel), false);
            handlers.set(channel, handler);
        }
    }, f.service(), {
        authorizeSender: event => event,
        toolMenu: {
            async load() {
                const catalog = await require("../extensions/tool-catalog").buildCombinedToolCatalog(f.config.load());

                return {
                    root: catalog.root,
                    canonicalRoot: catalog.canonicalRoot,
                    roots: catalog.roots,
                    canonicalRoots: catalog.canonicalRoots,
                    status: catalog.status,
                    complete: catalog.complete,
                    rows: []
                };
            },
            review: async id => ({ id, copied: true }),
            enable: async id => ({ id, cancelled: true }),
            disable: async id => ({ id, state: "disabled" })
        }
    });

    assert.deepEqual([...handlers.keys()], [
        "extensions:load",
        "extensions:choose-root",
        "extensions:reset-root",
        "extensions:create-root",
        "extensions:review-tool",
        "extensions:enable-tool",
        "extensions:disable-tool",
        "extensions:set-reminder-policy",
        "extensions:restore-defaults"
    ]);

    const loaded = await handlers.get("extensions:load")({});

    assert.equal(loaded.ok, true);
    assert.deepEqual(Object.keys(loaded.catalogs), EXTENSION_KINDS);

    const cancelled = await handlers.get("extensions:choose-root")({}, "tools");

    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.cancelled, true);

    const reset = await handlers.get("extensions:reset-root")({}, "tools");

    assert.equal(reset.ok, true);
    assert.equal(reset.settings.overrides.tools, null);

    const created = await handlers.get("extensions:create-root")({}, "tools");

    assert.equal(created.ok, true);
    assert.equal(fs.statSync(created.settings.roots.tools).isDirectory(), true);

    const invalid = await handlers.get("extensions:choose-root")({}, "../tools");

    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /Unknown extension kind/);
});