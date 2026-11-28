const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");

const { createTrackingStore } = require("../agent/modules/text/git-tracking-store");

const execute = promisify(execFile);
const storeModule = require.resolve("../agent/modules/text/git-tracking-store");
const trackingModule = require.resolve("../agent/modules/text/git-tracking");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tracking-store-"));

    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    return {
        directory,
        storage: path.join(directory, "storage"),
        repository: { root: path.join(directory, "repository"), head: "first" }
    };
}

function increment(state) {
    return { ...state, cycles: state.cycles + 1, readCycles: state.readCycles + 1 };
}

test("Tracking state survives store recreation", async t => {
    const { storage, repository } = fixture(t);

    await createTrackingStore(storage).update(repository, increment);
    await createTrackingStore(storage).update(repository, increment);

    assert.deepEqual(await createTrackingStore(storage).update(repository), {
        head: "first", cycles: 2, readCycles: 2
    });
});

test("Tracking state resets persistently when HEAD changes", async t => {
    const { storage, repository } = fixture(t);
    const store = createTrackingStore(storage);

    await store.update(repository, increment);

    const next = { ...repository, head: "second" };

    assert.deepEqual(await store.update(next), {
        head: "second", cycles: 0, readCycles: 0
    });

    assert.equal((await createTrackingStore(storage).update(next)).cycles, 0);
    assert.equal((await store.update(next, increment)).cycles, 1);
    assert.equal((await store.update(repository)).cycles, 0);
});

test("Different repository roots have independent persisted counters", async t => {
    const { storage, repository } = fixture(t);
    const store = createTrackingStore(storage);
    const other = { ...repository, root: `${repository.root}-other` };

    await store.update(repository, increment);
    await store.update(repository, increment);
    await store.update(other, increment);

    assert.equal((await store.update(repository)).cycles, 2);
    assert.equal((await store.update(other)).cycles, 1);
});

test("Corrupt tracking data is reported without silently overwriting it", async t => {
    const { storage, repository } = fixture(t);
    const store = createTrackingStore(storage);

    await store.update(repository, increment);

    const file = path.join(storage, fs.readdirSync(storage).find(name => name.endsWith(".json")));
    const damaged = '{"version":1,"state":{"cycles":-1}}';

    fs.writeFileSync(file, damaged);

    await assert.rejects(store.update(repository, increment), /Invalid Git tracking data/);
    assert.equal(fs.readFileSync(file, "utf8"), damaged);
    assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("Independent processes cannot lose concurrent counter updates", { timeout: 15000 }, async t => {
    const { storage, repository } = fixture(t);

    const source = `
        const { createTrackingStore } = require(${JSON.stringify(storeModule)});
        const store = createTrackingStore(${JSON.stringify(storage)});
        const repository = ${JSON.stringify(repository)};

        (async () => {
            for (let i = 0; i < 20; i++) {
                await store.update(repository, state => ({
                    ...state, cycles: state.cycles + 1, readCycles: state.readCycles + 1
                }));
            }
        })().catch(error => {
            console.error(error);
            process.exitCode = 1;
        });
    `;

    await Promise.all(Array.from({ length: 4 }, () =>
        execute(process.execPath, ["-e", source], { windowsHide: true })
    ));

    assert.deepEqual(await createTrackingStore(storage).update(repository), {
        head: "first", cycles: 80, readCycles: 80
    });

    assert.equal(fs.readdirSync(storage).length, 1);
});

test("Git tracking persists across separate application processes and supports unborn HEAD", {
    timeout: 30000
}, async t => {
    const { storage, repository } = fixture(t);

    fs.mkdirSync(repository.root);

    function git(...args) {
        return execFileSync("git", args, {
            cwd: repository.root, encoding: "utf8", windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"]
        }).trim();
    }

    git("init", "-q", "-b", "main");
    git("config", "user.name", "CopyTerminal Test");
    git("config", "user.email", "copyterminal@example.invalid");

    async function observe(record) {
        const source = `
            const tracking = require(${JSON.stringify(trackingModule)});
            tracking.configureTrackingStore(${JSON.stringify(storage)});

            (async () => {
                const snapshot = await tracking.${record ? "recordRunStart" : "getTracking"}(
                    ${JSON.stringify(repository.root)}, { mode: "agent", readOnly: true }
                );

                console.log(JSON.stringify(snapshot));
            })().catch(error => {
                console.error(error);
                process.exitCode = 1;
            });
        `;

        const { stdout } = await execute(process.execPath, ["-e", source], { windowsHide: true });

        return JSON.parse(stdout);
    }

    const first = await observe(true);

    assert.equal(first.head, null);
    assert.equal(first.cycles, 1);
    assert.match(first.summary, /no commits/);

    const restored = await observe(false);

    assert.equal(restored.cycles, 1);
    assert.equal(restored.readCycles, 1);

    assert.equal((await observe(true)).cycles, 2);

    git("commit", "--allow-empty", "-qm", "Initial commit");

    const afterCommit = await observe(false);

    assert.notEqual(afterCommit.head, null);
    assert.equal(afterCommit.cycles, 0);
    assert.equal(afterCommit.readCycles, 0);

    assert.equal((await observe(true)).cycles, 1);
});