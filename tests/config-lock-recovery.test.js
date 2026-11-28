const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");

const { acquireConfigLock, withConfigLock } = require("../config-lock");
const { createTrackingStore } = require("../agent/modules/text/git-tracking-store");

const execute = promisify(execFile);
const lockModule = require.resolve("../config-lock");
const storeModule = require.resolve("../agent/modules/text/git-tracking-store");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-lock-recovery-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return {
        directory,
        file: path.join(directory, "settings.json")
    };
}

function abandonLock(file) {
    const source = `
        const { acquireConfigLock } = require(${JSON.stringify(lockModule)});
        acquireConfigLock(${JSON.stringify(file)});
        console.log(process.pid);
        process.exit(0);
    `;

    const output = execFileSync(process.execPath, ["-e", source], {
        encoding: "utf8", windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });

    return Number(output.trim());
}

test("A lock abandoned by an exited process can be recovered", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;
    const ownerPid = abandonLock(file);

    assert.equal(fs.existsSync(lockPath), true);
    assert.equal(fs.readdirSync(lockPath).length, 1);
    assert.match(fs.readdirSync(lockPath)[0], new RegExp(`^owner-${ownerPid}-`));

    let entered = false;

    withConfigLock(file, () => {
        entered = true;

        const entries = fs.readdirSync(lockPath);

        assert.equal(entries.length, 1);
        assert.match(entries[0], new RegExp(`^owner-${process.pid}-`));
    });

    assert.equal(entered, true);
    assert.equal(fs.existsSync(lockPath), false);
});

test("An active owner's marker cannot be removed by another acquisition", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;
    const release = acquireConfigLock(file);

    try {
        const original = fs.readdirSync(lockPath);

        assert.throws(() => acquireConfigLock(file), {
            code: "CONFIG_LOCK_BUSY"
        });

        assert.deepEqual(fs.readdirSync(lockPath), original);
    } finally {
        release();
    }

    assert.equal(fs.existsSync(lockPath), false);
});

test("Empty abandoned lock directories are reusable", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;

    fs.mkdirSync(lockPath);

    assert.equal(withConfigLock(file, () => "success"), "success");
    assert.equal(fs.existsSync(lockPath), false);
});

test("Unknown lock entries are preserved rather than deleted", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;

    fs.mkdirSync(lockPath);

    const unknown = path.join(lockPath, "unknown.txt");
    fs.writeFileSync(unknown, "keep");

    assert.throws(() => acquireConfigLock(file), {
        code: "CONFIG_LOCK_BUSY"
    });

    assert.equal(fs.readFileSync(unknown, "utf8"), "keep");
});

test("Legacy lock files are preserved for safe manual inspection", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;
    const contents = JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() });

    fs.writeFileSync(lockPath, contents);

    assert.throws(() => acquireConfigLock(file), {
        code: "CONFIG_LOCK_BUSY"
    });

    assert.equal(fs.readFileSync(lockPath, "utf8"), contents);
});

test("Repeated release cannot delete a subsequent owner's lock", t => {
    const { file } = fixture(t);
    const lockPath = `${file}.lock`;

    const first = acquireConfigLock(file);
    first();

    const second = acquireConfigLock(file);

    try {
        const entries = fs.readdirSync(lockPath);

        first();

        assert.deepEqual(fs.readdirSync(lockPath), entries);
    } finally {
        second();
    }

    assert.equal(fs.existsSync(lockPath), false);
});

test("Multiple processes safely recover a stale tracking lock without losing increments", {
    timeout: 30000
}, async t => {
    const { directory } = fixture(t);
    const storage = path.join(directory, "storage");
    const repository = { root: path.join(directory, "repository"), head: "first" };

    const store = createTrackingStore(storage);

    await store.update(repository);

    const file = path.join(storage, fs.readdirSync(storage).find(name => name.endsWith(".json")));

    abandonLock(file);

    const source = `
        const { createTrackingStore } = require(${JSON.stringify(storeModule)});
        const store = createTrackingStore(${JSON.stringify(storage)});
        const repository = ${JSON.stringify(repository)};

        (async () => {
            for (let i = 0; i < 20; i++) {
                await store.update(repository, state => ({
                    ...state, cycles: state.cycles + 1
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

    assert.deepEqual(await store.update(repository), {
        head: "first", cycles: 80, readCycles: 0
    });

    assert.equal(fs.existsSync(`${file}.lock`), false);
});