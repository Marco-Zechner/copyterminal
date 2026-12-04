const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
    DIRECTORY_NAME, createInstanceProfile,
    sweepAbandonedProfiles, removeAbandonedProfile
} = require("../instance-profile");

const linuxOnly = { skip: process.platform !== "linux", timeout: 15000 };

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-private-profile-test-"));

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    return directory;
}

test("Linux instance profiles use a private effective-user namespace", linuxOnly, t => {
    const directory = fixture(t);
    const profile = createInstanceProfile(directory);
    const uid = process.geteuid();

    assert.equal(DIRECTORY_NAME, `copyterminal-profiles-v1-${uid}`);
    assert.equal(path.basename(profile.root), DIRECTORY_NAME);

    for (const folder of [profile.root, profile.directory]) {
        const stat = fs.lstatSync(folder);

        assert.equal(stat.uid, uid);
        assert.equal(stat.mode & 0o077, 0);
        assert.ok(stat.isDirectory());
    }
});

test("Linux instance creation and recovery reject an insecure existing root", linuxOnly, async t => {
    const directory = fixture(t);
    const profile = createInstanceProfile(directory);
    const sentinel = path.join(profile.directory, "keep.txt");

    fs.writeFileSync(sentinel, "keep");

    fs.chmodSync(profile.root, 0o755);

    try {
        assert.throws(() => createInstanceProfile(directory), /group or other access/);
        await assert.rejects(() => sweepAbandonedProfiles(profile.root), /group or other access/);

        assert.equal(fs.statSync(profile.root).mode & 0o777, 0o755);
        assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
    } finally {
        fs.chmodSync(profile.root, 0o700);
    }
});

test("Linux rejects a managed root attributed to another user", linuxOnly, async t => {
    const directory = fixture(t);
    const profile = createInstanceProfile(directory);
    const originalLstat = fs.lstatSync;
    const uid = process.geteuid();

    const mock = t.mock.method(fs, "lstatSync", function (filename, ...args) {
        const stat = originalLstat.call(fs, filename, ...args);

        if (filename === profile.root) stat.uid = uid === 0 ? 1 : 0;

        return stat;
    });

    try {
        assert.throws(() => createInstanceProfile(directory), /not owned by the current user/);
        await assert.rejects(() => sweepAbandonedProfiles(profile.root), /not owned by the current user/);
    } finally {
        mock.mock.restore();
    }

    assert.ok(fs.existsSync(profile.directory));
});

test("Linux recovery preserves insecure abandoned profile directories", linuxOnly, async t => {
    const directory = fixture(t);
    const modulePath = require.resolve("../instance-profile");

    const script = [
        `const { createInstanceProfile } = require(${JSON.stringify(modulePath)});`,
        `console.log(JSON.stringify(createInstanceProfile(${JSON.stringify(directory)})));`
    ].join("\n");

    const profile = JSON.parse(execFileSync(process.execPath, ["-e", script], {
        encoding: "utf8", timeout: 10000
    }));

    const sentinel = path.join(profile.directory, "keep.txt");

    fs.writeFileSync(sentinel, "keep");
    fs.chmodSync(profile.directory, 0o755);

    const result = await removeAbandonedProfile(profile.root, profile.name, { settleMs: 0 });

    assert.equal(result.status, "deferred");
    assert.match(result.error, /group or other access/);
    assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
    assert.equal(fs.statSync(profile.directory).mode & 0o777, 0o755);

    fs.chmodSync(profile.directory, 0o700);

    const recovered = await removeAbandonedProfile(profile.root, profile.name, { settleMs: 0 });

    assert.equal(recovered.status, "removed");
    assert.equal(fs.existsSync(profile.directory), false);
});

test("Linux profile recovery does not touch other user namespaces", linuxOnly, async t => {
    const directory = fixture(t);
    const uid = process.geteuid();

    const preserved = [
        path.join(directory, "copyterminal-profiles-v1"),
        path.join(directory, `copyterminal-profiles-v1-${uid === 0 ? 1 : 0}`)
    ];

    for (const folder of preserved) {
        fs.mkdirSync(folder, { mode: 0o700 });
        fs.writeFileSync(path.join(folder, "keep.txt"), "keep");
    }

    const profile = createInstanceProfile(directory);

    await sweepAbandonedProfiles(profile.root, { settleMs: 0 });

    for (const folder of preserved) {
        assert.equal(fs.readFileSync(path.join(folder, "keep.txt"), "utf8"), "keep");
    }
});