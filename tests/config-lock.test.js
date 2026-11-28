const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { withConfigLock } = require("../config-lock");
const { createSettingsConfig } = require("../settings-config");
const { createGlobalIgnoreConfig } = require("../agent/tools/global-ignore-config");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-config-lock-"));

    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    return path.join(directory, "config.json");
}

test("Configuration locks protect the operation and release after success", t => {
    const file = fixture(t);

    const result = withConfigLock(file, () => {
        assert.equal(fs.existsSync(`${file}.lock`), true);
        return 42;
    });

    assert.equal(result, 42);
    assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("Configuration locks release after an operation throws", t => {
    const file = fixture(t);

    assert.throws(() => withConfigLock(file, () => {
        throw new Error("Operation failed");
    }), /Operation failed/);

    assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("An existing lock cannot be acquired or removed by another writer", t => {
    const directory = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "copyterminal-lock-ownership-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const file = require("node:path").join(directory, "settings.json");
    const lockPath = file + ".lock";

    withConfigLock(file, () => {
        const entries = fs.readdirSync(lockPath);
        assert.equal(entries.length, 1);

        const ownerPath = require("node:path").join(lockPath, entries[0]);
        const original = fs.readFileSync(ownerPath, "utf8");
        let secondEntered = false;

        assert.throws(() => withConfigLock(file, () => {
            secondEntered = true;
        }), { code: "CONFIG_LOCK_BUSY" });

        assert.equal(secondEntered, false);
        assert.deepEqual(fs.readdirSync(lockPath), entries);
        assert.equal(fs.readFileSync(ownerPath, "utf8"), original);
    });

    assert.equal(fs.existsSync(lockPath), false);
});

test("Independent configuration files can be locked independently", t => {
    const first = fixture(t);
    const second = path.join(path.dirname(first), "other.json");

    withConfigLock(first, () => {
        withConfigLock(second, () => {
            assert.equal(fs.existsSync(`${first}.lock`), true);
            assert.equal(fs.existsSync(`${second}.lock`), true);
        });
    });
});

test("Menu settings reject writes while another writer holds the lock", t => {
    const file = fixture(t);
    const config = createSettingsConfig(file);

    withConfigLock(file, () => {
        assert.throws(() => config.save({}), /Configuration is locked/);
        assert.equal(fs.existsSync(file), false);
    });
});

test("Global ignore settings reject writes while another writer holds the lock", t => {
    const file = fixture(t);
    const config = createGlobalIgnoreConfig(file);
    const original = config.load();

    withConfigLock(file, () => {
        assert.throws(() => config.save("node_modules\n", original.revision), /Configuration is locked/);
        assert.deepEqual(config.load(), original);
    });

    const saved = config.save("node_modules\n", original.revision);

    assert.equal(saved.text, "node_modules\n");
    assert.notEqual(saved.revision, original.revision);
});

test("Stale global ignore revisions cannot overwrite a completed write", t => {
    const file = fixture(t);
    const config = createGlobalIgnoreConfig(file);
    const original = config.load();

    config.save("first\n", original.revision);

    assert.throws(() => config.save("second\n", original.revision), /changed externally/);
    assert.equal(config.load().text, "first\n");
    assert.equal(fs.existsSync(`${file}.lock`), false);
});