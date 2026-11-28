const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { withConfigLock } = require("../config-lock");
const { createTrackingStore } = require("../agent/modules/text/git-tracking-store");

test("Transient Windows lock acquisition errors are retried without duplicate increments", {
    skip: process.platform !== "win32", timeout: 10000
}, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-lock-retry-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const storage = path.join(directory, "storage");
    const repository = { root: path.join(directory, "repository"), head: "first" };

    const originalOpen = fs.openSync;
    let simulatedFailures = 0;
    let transformations = 0;

    t.mock.method(fs, "openSync", function (file, ...args) {
        if (String(file).endsWith(".lock") && simulatedFailures < 3) {
            simulatedFailures++;

            const error = new Error("Simulated Windows filesystem contention");
            error.code = "EPERM";
            throw error;
        }

        return originalOpen.call(fs, file, ...args);
    });

    const store = createTrackingStore(storage);

    const state = await store.update(repository, current => {
        transformations++;
        current.cycles++;
        return current;
    });

    assert.equal(simulatedFailures, 3);
    assert.equal(transformations, 1);
    assert.equal(state.cycles, 1);
    assert.equal((await store.update(repository)).cycles, 1);
});

test("Errors inside protected operations are not classified as lock contention", t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-lock-error-"));

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const file = path.join(directory, "settings.json");
    const original = new Error("Protected operation failed");

    original.code = "EPERM";

    assert.throws(() => withConfigLock(file, () => {
        throw original;
    }), error => error === original);

    assert.equal(fs.existsSync(`${file}.lock`), false);
});