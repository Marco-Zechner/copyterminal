const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const {
    DIRECTORY_NAME, getOwnerPid, isDefinitelyDead,
    createInstanceProfile, removeAbandonedProfile,
    sweepAbandonedProfiles, waitAndCleanup
} = require("../instance-profile");

const execute = promisify(execFile);
const modulePath = require.resolve("../instance-profile");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-profile-test-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return directory;
}

async function createExitedOwner(directory, executable = null) {
    const source = `
        const {
            createInstanceProfile, launchProfileCleanup
        } = require(${JSON.stringify(modulePath)});

        const profile = createInstanceProfile(${JSON.stringify(directory)});

        require("node:fs").writeFileSync(
            require("node:path").join(profile.directory, "example.txt"), "profile content"
        );

        if (${JSON.stringify(executable !== null)}) {
            launchProfileCleanup(profile, {
                executable: ${JSON.stringify(executable)}
            });
        }

        console.log(JSON.stringify(profile));
    `;

    const { stdout } = await execute(process.execPath, ["-e", source], {
        windowsHide: true, timeout: 10000
    });

    return JSON.parse(stdout.trim());
}

async function until(predicate, message, timeout = 15000) {
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
        if (predicate()) return;

        await sleep(50);
    }

    assert.fail(message);
}

test("Instance profiles have unique identities within their dedicated namespace", t => {
    const directory = fixture(t);

    const first = createInstanceProfile(directory);
    const second = createInstanceProfile(directory);

    assert.notEqual(first.name, second.name);
    assert.notEqual(first.directory, second.directory);
    assert.equal(first.root, second.root);
    assert.equal(path.basename(first.root), DIRECTORY_NAME);

    for (const profile of [first, second]) {
        assert.equal(getOwnerPid(profile.name), process.pid);
        assert.equal(path.dirname(profile.directory), profile.root);
        assert.ok(fs.statSync(profile.directory).isDirectory());
    }
});

test("An active owner's profile cannot be removed by cleanup or recovery", async t => {
    const profile = createInstanceProfile(fixture(t));

    const file = path.join(profile.directory, "keep.txt");

    fs.writeFileSync(file, "keep");

    const result = await removeAbandonedProfile(profile.root, profile.name, {
        settleMs: 0
    });

    assert.equal(result.status, "active");

    const swept = await sweepAbandonedProfiles(profile.root, { settleMs: 0 });

    assert.equal(swept[0].status, "active");
    assert.equal(fs.readFileSync(file, "utf8"), "keep");

    const waited = await waitAndCleanup(profile.root, profile.name, {
        attempts: 2, pollMs: 5, settleMs: 0
    });

    assert.equal(waited.status, "active");
    assert.ok(fs.existsSync(profile.directory));
});

test("Recovery removes an exited owner's profile while preserving active profiles", {
    timeout: 20000
}, async t => {
    const directory = fixture(t);
    const active = createInstanceProfile(directory);
    const abandoned = await createExitedOwner(directory);

    assert.notEqual(getOwnerPid(abandoned.name), process.pid);
    assert.ok(fs.existsSync(abandoned.directory));

    const results = await sweepAbandonedProfiles(active.root, { settleMs: 0 });

    assert.equal(results.find(result => result.name === active.name).status, "active");

    assert.equal(results.find(result => result.name === abandoned.name).status,
        "removed");

    assert.ok(fs.existsSync(active.directory));
    assert.ok(!fs.existsSync(abandoned.directory));
});

test("Recovery leaves legacy profiles and unrecognized directories untouched", async t => {
    const directory = fixture(t);
    const active = createInstanceProfile(directory);

    const preserved = [
        path.join(directory, "copyterminal-instance-abcdef"),
        path.join(active.root, "unknown-directory"),
        path.join(active.root, "instance-invalid-owner")
    ];

    for (const folder of preserved) {
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, "keep.txt"), "keep");
    }

    await sweepAbandonedProfiles(active.root, { settleMs: 0 });

    for (const folder of preserved) {
        assert.equal(fs.readFileSync(path.join(folder, "keep.txt"), "utf8"), "keep");
    }
});

test("Recovery never follows a profile directory junction or symbolic link", {
    timeout: 20000
}, async t => {
    const directory = fixture(t);
    const abandoned = await createExitedOwner(directory);

    fs.rmSync(abandoned.directory, { recursive: true });

    const unrelated = path.join(directory, "unrelated");

    fs.mkdirSync(unrelated);
    fs.writeFileSync(path.join(unrelated, "keep.txt"), "keep");

    fs.symlinkSync(unrelated, abandoned.directory,
        process.platform === "win32" ? "junction" : "dir");

    const result = await removeAbandonedProfile(abandoned.root, abandoned.name, {
        settleMs: 0
    });

    assert.equal(result.status, "unrecognized");
    assert.ok(fs.lstatSync(abandoned.directory).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(unrelated, "keep.txt"), "utf8"), "keep");
});

test("Instance profile creation rejects a redirected managed directory", t => {
    const directory = fixture(t);
    const unrelated = path.join(directory, "unrelated");

    fs.mkdirSync(unrelated);

    fs.symlinkSync(unrelated, path.join(directory, DIRECTORY_NAME),
        process.platform === "win32" ? "junction" : "dir");

    assert.throws(() => createInstanceProfile(directory), /symbolic link/);
    assert.deepEqual(fs.readdirSync(unrelated), []);
});

test("Invalid and ambiguous owner identities are treated conservatively", t => {
    for (const name of [
        "", "../outside", "instance-1", "unknown",
        `instance-0-${randomUUID()}`,
        `instance-999999999999-${randomUUID()}`
    ]) {
        assert.equal(getOwnerPid(name), null);
    }

    const pid = 123456;

    t.mock.method(process, "kill", () => {
        const error = new Error("Access denied");

        error.code = "EPERM";
        throw error;
    });

    assert.equal(isDefinitelyDead(pid), false);
    assert.equal(isDefinitelyDead(-1), false);
});

test("Failed removal remains recoverable on a subsequent startup", {
    timeout: 20000
}, async t => {
    const abandoned = await createExitedOwner(fixture(t));

    const mock = t.mock.method(fs.promises, "rm", async () => {
        const error = new Error("Simulated Chromium file lock");

        error.code = "EBUSY";
        throw error;
    });

    const deferred = await removeAbandonedProfile(abandoned.root, abandoned.name, {
        settleMs: 0
    });

    assert.equal(deferred.status, "deferred");
    assert.match(deferred.error, /Chromium file lock/);
    assert.ok(fs.existsSync(abandoned.directory));

    mock.mock.restore();

    const recovered = await removeAbandonedProfile(abandoned.root, abandoned.name, {
        settleMs: 0
    });

    assert.equal(recovered.status, "removed");
    assert.ok(!fs.existsSync(abandoned.directory));
});

test("A detached Node helper cleans up its owner's profile after process exit", {
    timeout: 25000
}, async t => {
    const profile = await createExitedOwner(fixture(t), process.execPath);

    await until(() => !fs.existsSync(profile.directory),
        "Detached cleanup helper did not remove the exited owner's profile");
});

test("The actual Electron executable supports detached Node-mode profile cleanup", {
    timeout: 25000
}, async t => {
    const electron = require("electron");
    const directory = fixture(t);

    const active = createInstanceProfile(directory);
    const abandoned = await createExitedOwner(directory, electron);

    await until(() => !fs.existsSync(abandoned.directory),
        "Electron Node-mode cleanup helper did not remove the exited owner's profile");

    assert.ok(fs.existsSync(active.directory));
});