const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createRootConfig } = require("../root-config");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-root-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const first = path.join(directory, "project with spaces ü");
    const second = path.join(directory, "project-b");
    const settings = path.join(directory, "settings", "root-settings.json");

    fs.mkdirSync(first);
    fs.mkdirSync(second);

    return { directory, first, second, settings };
}

test("uses the home directory when no root has been saved", t => {
    const { first, settings } = fixture(t);
    const config = createRootConfig(settings, { homeDirectory: first });

    assert.deepEqual(config.load(), {
        path: first,
        source: "default",
        warning: null
    });
});

test("saves and restores the last selected root", t => {
    const { first, settings } = fixture(t);
    const config = createRootConfig(settings);

    assert.equal(config.save(first), first);

    assert.deepEqual(config.load(), {
        path: first,
        source: "saved",
        warning: null
    });
});

test("a CLI startup root overrides the saved root without changing it", t => {
    const { first, second, settings } = fixture(t);
    const config = createRootConfig(settings);

    config.save(first);

    assert.deepEqual(config.load(second), {
        path: second,
        source: "command-line",
        warning: null
    });

    assert.equal(config.load().path, first);
});

test("an invalid CLI root falls back to the saved root without overwriting it", t => {
    const { first, directory, settings } = fixture(t);
    const config = createRootConfig(settings);

    config.save(first);
    const originalSettings = fs.readFileSync(settings, "utf8");

    const result = config.load(path.join(directory, "missing"));

    assert.equal(result.path, first);
    assert.equal(result.source, "saved");
    assert.match(result.warning, /Startup root is unavailable/);
    assert.equal(fs.readFileSync(settings, "utf8"), originalSettings);
});

test("an unavailable saved root falls back to the home directory", t => {
    const { first, directory, settings } = fixture(t);
    const config = createRootConfig(settings, { homeDirectory: first });
    const missing = path.join(directory, "deleted-project");

    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ version: 1, root: missing }));

    const result = config.load();

    assert.equal(result.path, first);
    assert.equal(result.source, "default");
    assert.match(result.warning, /Saved root folder is unavailable/);
});

test("malformed settings do not prevent startup", t => {
    const { first, settings } = fixture(t);
    const config = createRootConfig(settings, { homeDirectory: first });

    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, "{ invalid json");

    const result = config.load();

    assert.equal(result.path, first);
    assert.match(result.warning, /Saved root settings could not be read/);
});

test("saving nonexistent paths and files is rejected", t => {
    const { directory, first, settings } = fixture(t);
    const config = createRootConfig(settings);

    const file = path.join(directory, "not-a-directory");
    fs.writeFileSync(file, "test");

    assert.throws(() => config.save(path.join(directory, "missing")), /does not exist/);
    assert.throws(() => config.save(file), /not a directory/);

    config.save(first);
    assert.equal(config.load().path, first);
});

test("a newly selected root replaces the previously saved root", t => {
    const { first, second, settings } = fixture(t);
    const config = createRootConfig(settings);

    config.save(first);
    config.save(second);

    assert.equal(config.load().path, second);
});