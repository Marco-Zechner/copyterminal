const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { withConfigLock } = require("../config-lock");
const { EXTENSION_KINDS, MAX_CONFIG_BYTES, createExtensionConfig } = require("../extensions/config");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-config-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const data = path.join(directory, "app-data");
    const file = path.join(data, "extension-settings.json");
    const config = createExtensionConfig(data);

    function createDirectory(name) {
        const location = path.join(directory, name);
        fs.mkdirSync(location, { recursive: true });
        return fs.realpathSync.native(location);
    }

    return { directory, data, file, config, createDirectory };
}

test("Default extension roots are independent of the selected project and create no files on load", t => {
    const f = fixture(t);
    const state = f.config.load();

    assert.equal(state.version, 1);

    for (const kind of EXTENSION_KINDS) {
        assert.equal(state.roots[kind], path.join(f.data, "extensions", kind));
        assert.equal(state.roots[kind], state.defaults[kind]);
        assert.equal(state.overrides[kind], null);
        assert.equal(fs.existsSync(state.roots[kind]), false);
    }

    assert.equal(fs.existsSync(f.data), false);
    assert.deepEqual(f.config.load(), state);
});

test("Configuration snapshots cannot be mutated by consumers", t => {
    const f = fixture(t);
    const state = f.config.load();

    assert.equal(Object.isFrozen(state), true);
    assert.equal(Object.isFrozen(state.roots), true);
    assert.equal(Object.isFrozen(state.defaults), true);
    assert.equal(Object.isFrozen(state.overrides), true);
    assert.equal(Object.isFrozen(EXTENSION_KINDS), true);
});

test("Each extension root can be configured independently and persists across service instances", t => {
    const f = fixture(t);
    const tools = f.createDirectory("Meine Werkzeuge #1");
    const skills = f.createDirectory("Skills");
    const reminders = f.createDirectory("Reminders");

    f.config.save({ tools });
    f.config.save({ skills });
    f.config.save({ reminders });

    const reopened = createExtensionConfig(f.data);
    const state = reopened.load();

    assert.deepEqual(state.roots, { tools, skills, reminders });
    assert.deepEqual(state.overrides, { tools, skills, reminders });

    const saved = JSON.parse(fs.readFileSync(f.file, "utf8"));

    assert.deepEqual(saved, {
        version: 1,
        roots: { tools, skills, reminders }
    });
});

test("Separate instances merge partial changes using current persistent settings", t => {
    const f = fixture(t);
    const other = createExtensionConfig(f.data);

    const tools = f.createDirectory("tools");
    const skills = f.createDirectory("skills");
    const reminders = f.createDirectory("reminders");

    const initial = other.load();

    f.config.save({ tools });
    other.save({ skills });
    f.config.save({ reminders });

    assert.equal(initial.overrides.tools, null);
    assert.deepEqual(other.load().roots, { tools, skills, reminders });
    assert.deepEqual(f.config.load().roots, { tools, skills, reminders });
});

test("Changing or resetting an extension root never moves or deletes extension files", t => {
    const f = fixture(t);

    const first = f.createDirectory("first");
    const second = f.createDirectory("second");

    const artifact = path.join(first, "existing.txt");
    fs.writeFileSync(artifact, "keep this file");

    f.config.save({ tools: first });
    f.config.save({ tools: second });

    const reset = f.config.save({ tools: null });

    assert.equal(reset.roots.tools, reset.defaults.tools);
    assert.equal(reset.overrides.tools, null);
    assert.equal(fs.readFileSync(artifact, "utf8"), "keep this file");
    assert.deepEqual(fs.readdirSync(second), []);
    assert.equal(fs.existsSync(reset.defaults.tools), false);
});

test("An unavailable configured directory remains selected rather than silently falling back", t => {
    const f = fixture(t);
    const tools = f.createDirectory("removable-tools");
    const skills = f.createDirectory("skills");

    f.config.save({ tools });
    fs.rmdirSync(tools);

    assert.equal(f.config.load().roots.tools, tools);

    f.config.save({ skills });

    assert.equal(f.config.load().roots.tools, tools);
    assert.equal(f.config.load().roots.skills, skills);
});

test("Explicit directory selection rejects relative paths, missing paths, files and invalid settings", t => {
    const f = fixture(t);
    const ordinaryFile = path.join(f.directory, "file.txt");

    fs.writeFileSync(ordinaryFile, "not a directory");

    const invalid = [
        null,
        [],
        { tools: "" },
        { tools: "relative/tools" },
        { tools: 12 },
        { tools: false },
        { tools: path.join(f.directory, "missing") },
        { tools: ordinaryFile },
        { tools: f.directory + "\0" },
        { unknown: f.directory },
        JSON.parse('{"__proto__":null}')
    ];

    for (const patch of invalid) {
        assert.throws(() => f.config.save(patch));
    }

    assert.equal(fs.existsSync(f.file), false);
    assert.throws(() => createExtensionConfig("relative-data"));
    assert.throws(() => createExtensionConfig(undefined));
});

test("Explicit selection stores the canonical directory rather than a directory alias", t => {
    const f = fixture(t);
    const target = f.createDirectory("target");
    const alias = path.join(f.directory, "alias");

    fs.symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");

    const state = f.config.save({ tools: alias });

    assert.equal(state.roots.tools, fs.realpathSync.native(target));
    assert.equal(state.overrides.tools, fs.realpathSync.native(target));
});

test("Malformed or unsupported saved settings are never overwritten", t => {
    const f = fixture(t);
    const tools = f.createDirectory("tools");

    fs.mkdirSync(f.data, { recursive: true });

    const invalid = [
        "{broken",
        "null",
        JSON.stringify({ version: 2, roots: {} }),
        JSON.stringify({ version: 1, roots: {} }),
        JSON.stringify({ version: 1, roots: { tools: "relative", skills: null, reminders: null } }),
        JSON.stringify({ version: 1, roots: { tools: null, skills: null, reminders: null, other: null } }),
        JSON.stringify({ version: 1, roots: { tools: null, skills: null, reminders: null }, extra: true })
    ];

    for (const original of invalid) {
        fs.writeFileSync(f.file, original);

        assert.throws(() => f.config.load(), /Invalid extension-settings/);
        assert.throws(() => f.config.save({ tools }), /Invalid extension-settings/);
        assert.equal(fs.readFileSync(f.file, "utf8"), original);
    }
});

test("Oversized and non-regular configuration files are rejected", t => {
    const f = fixture(t);

    fs.mkdirSync(f.data, { recursive: true });
    fs.writeFileSync(f.file, " ".repeat(MAX_CONFIG_BYTES + 1));

    assert.throws(() => f.config.load(), /too large/);
    assert.throws(() => f.config.save({ tools: null }), /too large/);

    fs.unlinkSync(f.file);
    fs.mkdirSync(f.file);

    assert.throws(() => f.config.load(), /regular file/);
    assert.throws(() => f.config.save({ tools: null }), /regular file/);
    assert.equal(fs.statSync(f.file).isDirectory(), true);
});

test("A held configuration lock prevents another instance from overwriting settings", t => {
    const f = fixture(t);
    const first = f.createDirectory("first");
    const second = f.createDirectory("second");

    f.config.save({ tools: first });

    const original = fs.readFileSync(f.file, "utf8");

    withConfigLock(f.file, () => {
        assert.throws(() => f.config.save({ tools: second }), error => {
            return error.code === "CONFIG_LOCK_BUSY";
        });

        assert.equal(fs.readFileSync(f.file, "utf8"), original);
    });

    assert.equal(f.config.save({ tools: second }).roots.tools, second);
});

test("An empty configuration patch does not create persistent files", t => {
    const f = fixture(t);

    assert.deepEqual(f.config.save({}), f.config.load());
    assert.equal(fs.existsSync(f.data), false);
});

test("Successful saves leave no temporary configuration files or held locks", t => {
    const f = fixture(t);

    f.config.save({ tools: f.createDirectory("tools") });
    f.config.save({ skills: f.createDirectory("skills") });
    f.config.save({ tools: null });

    assert.deepEqual(fs.readdirSync(f.data), ["extension-settings.json"]);
});