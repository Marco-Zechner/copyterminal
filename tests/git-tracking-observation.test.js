const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { acquireConfigLock } = require("../config-lock");
const { createTrackingStore } = require("../agent/modules/text/git-tracking-store");
const tracking = require("../agent/modules/text/git-tracking");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-observation-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return {
        directory,
        root: path.join(directory, "repository"),
        storage: path.join(directory, "storage")
    };
}

function increment(state) {
    return { ...state, cycles: state.cycles + 1 };
}

test("Repository observation waits until the transaction lock is acquired", async t => {
    const { root, storage } = fixture(t);
    const store = createTrackingStore(storage);

    await store.update({ root, head: "old" }, increment);

    const file = path.join(storage, fs.readdirSync(storage).find(name => name.endsWith(".json")));

    const release = acquireConfigLock(file);
    let observedHead = "old";
    let observations = 0;

    const pending = store.updateObserved(root, async () => {
        observations++;
        return { root, head: observedHead };
    }, increment);

    try {
        assert.equal(observations, 0);
        observedHead = "new";
    } finally {
        release();
    }

    const result = await pending;

    assert.equal(observations, 1);
    assert.equal(result.repository.head, "new");
    assert.deepEqual(result.state, { head: "new", cycles: 1, readCycles: 0 });
});

test("An observer failure releases the lock without updating counters", async t => {
    const { root, storage } = fixture(t);
    const store = createTrackingStore(storage);

    await store.update({ root, head: "first" }, increment);

    await assert.rejects(store.updateObserved(root, async () => {
        throw new Error("Observation failed");
    }, increment), /Observation failed/);

    assert.equal((await store.update({ root, head: "first" })).cycles, 1);
    assert.equal(fs.readdirSync(storage).some(name => name.endsWith(".lock")), false);
});

test("External commit immediately before lock acquisition is observed correctly", {
    timeout: 30000
}, async t => {
    const { root, storage } = fixture(t);

    fs.mkdirSync(root);

    function git(...args) {
        return execFileSync("git", args, {
            cwd: root, encoding: "utf8", windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"]
        }).trim();
    }

    git("init", "-q", "-b", "main");
    git("config", "user.name", "CopyTerminal Test");
    git("config", "user.email", "copyterminal@example.invalid");
    git("commit", "--allow-empty", "-qm", "Initial commit");

    tracking.configureTrackingStore(storage);

    const initial = await tracking.recordRunStart(root, { readOnly: true });

    assert.equal(initial.cycles, 1);

    const originalOpen = fs.openSync;
    let committed = false;
    let newHead = null;

    t.mock.method(fs, "openSync", function (file, flags, ...args) {
        if (!committed && flags === "wx" && String(file).endsWith(".lock")) {
            committed = true;
            git("commit", "--allow-empty", "-qm", "External commit");
            newHead = git("rev-parse", "HEAD");
        }

        return originalOpen.call(fs, file, flags, ...args);
    });

    const refreshed = await tracking.getTracking(root);

    assert.equal(committed, true);
    assert.notEqual(newHead, initial.head);
    assert.equal(refreshed.head, newHead);
    assert.equal(refreshed.cycles, 0);
    assert.equal(refreshed.readCycles, 0);

    const next = await tracking.recordRunStart(root, { readOnly: true });

    assert.equal(next.head, newHead);
    assert.equal(next.cycles, 1);
    assert.equal(next.readCycles, 1);
});

test("Missing Git executable does not produce misleading tracking information", {
    timeout: 15000
}, t => {
    const { directory, storage } = fixture(t);
    const modulePath = require.resolve("../agent/modules/text/git-tracking");

    const env = Object.fromEntries(Object.entries(process.env)
        .filter(([key]) => key.toLowerCase() !== "path"));

    env.PATH = directory;

    const source = `
        const assert = require("node:assert/strict");
        const fs = require("node:fs");
        const tracking = require(${JSON.stringify(modulePath)});

        tracking.configureTrackingStore(${JSON.stringify(storage)});

        (async () => {
            assert.equal(await tracking.getTracking(process.cwd()), null);
            assert.equal(await tracking.recordRunStart(process.cwd()), null);
            assert.equal(fs.existsSync(${JSON.stringify(storage)}), false);

            const tracker = tracking.createRunTracker(process.cwd());
            tracker.start();

            assert.equal(await tracker.get(), null);
            console.log("Missing Git handled correctly");
        })().catch(error => {
            console.error(error);
            process.exitCode = 1;
        });
    `;

    const result = execFileSync(process.execPath, ["-e", source], {
        cwd: directory, env, encoding: "utf8", windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });

    assert.match(result, /Missing Git handled correctly/);
});

test("Asynchronous tracking failures are retained until the run requests its summary", {
    timeout: 15000
}, async t => {
    const { root, storage } = fixture(t);

    fs.mkdirSync(root);

    execFileSync("git", ["init", "-q", "-b", "main"], {
        cwd: root, windowsHide: true, stdio: "ignore"
    });

    fs.mkdirSync(storage);

    const originalOpen = fs.openSync;
    const failure = new Error("Simulated storage failure");

    let notify;
    const attempted = new Promise(resolve => { notify = resolve; });

    t.mock.method(fs, "openSync", function (file, flags, ...args) {
        if (flags === "wx" && String(file).endsWith(".lock")) {
            notify();
            throw failure;
        }

        return originalOpen.call(fs, file, flags, ...args);
    });

    tracking.configureTrackingStore(storage);

    const tracker = tracking.createRunTracker(root);
    tracker.start();

    await attempted;
    await new Promise(resolve => setImmediate(resolve));

    await assert.rejects(tracker.get(), error => error === failure);
});