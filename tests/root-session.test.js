const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createRootConfig } = require("../root-config");
const { createRootSession } = require("../root-session");

const {
    MAX_ROOTS, createAllowedRootsConfig, createRootAuthorization
} = require("../allowed-roots");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-root-session-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const roots = ["first", "second", "third"].map(name => {
        const folder = path.join(directory, name);

        fs.mkdirSync(folder);

        return fs.realpathSync.native(folder);
    });

    const [first, second, third] = roots;

    const rootFile = path.join(directory, "root-settings.json");
    const allowedFile = path.join(directory, "allowed-roots.json");

    const rootConfig = createRootConfig(rootFile, {
        homeDirectory: first
    });

    const config = createAllowedRootsConfig(allowedFile);
    const authorization = createRootAuthorization({ config });

    function createSession(startupRoot) {
        return createRootSession({
            rootConfig, authorization, startupRoot
        });
    }

    function createOtherSession(startupRoot) {
        const otherAuthorization = createRootAuthorization({
            config: createAllowedRootsConfig(allowedFile)
        });

        const session = createRootSession({
            rootConfig: createRootConfig(rootFile, { homeDirectory: first }),
            authorization: otherAuthorization,
            startupRoot
        });

        return { session, authorization: otherAuthorization };
    }

    return {
        directory, first, second, third, rootFile, allowedFile,
        rootConfig, config, authorization, createSession, createOtherSession
    };
}

test("Restoring a saved root does not authorize it for Agent switching", t => {
    const f = fixture(t);

    f.rootConfig.save(f.second);

    const session = f.createSession();

    assert.equal(session.load().path, f.second);
    assert.equal(session.load().source, "saved");
    assert.deepEqual(f.authorization.list(), { permanent: [], temporary: [] });

    assert.throws(() => f.authorization.resolveSwitch(f.second), /Root switch denied/);
});

test("A CLI startup override neither authorizes nor persists the selected root", t => {
    const f = fixture(t);

    f.rootConfig.save(f.first);

    const session = f.createSession(f.second);

    assert.equal(session.load().path, f.second);
    assert.equal(session.load().source, "command-line");
    assert.equal(f.rootConfig.load().path, f.first);
    assert.deepEqual(f.authorization.list().temporary, []);
});

test("Manual root selection saves the root and grants temporary authorization", t => {
    const f = fixture(t);
    const session = f.createSession();

    assert.equal(session.selectManual(f.second), f.second);

    assert.deepEqual(session.load(), {
        path: f.second, source: "saved", warning: null
    });

    assert.equal(f.rootConfig.load().path, f.second);
    assert.deepEqual(f.authorization.list(), {
        permanent: [], temporary: [f.second]
    });

    assert.equal(f.authorization.resolveSwitch(f.second), f.second);
    assert.equal(fs.existsSync(f.allowedFile), false);
});

test("Agent root transitions change only the instance-local root", t => {
    const f = fixture(t);
    const session = f.createSession();

    session.selectManual(f.first);
    f.config.add(f.second);

    const originalGrants = f.authorization.list();
    const originalRootSettings = fs.readFileSync(f.rootFile, "utf8");

    const destination = f.authorization.resolveSwitch(f.second);

    session.applySwitch(destination);

    assert.deepEqual(session.load(), {
        path: f.second, source: "agent", warning: null
    });

    assert.deepEqual(f.authorization.list(), originalGrants);

    assert.equal(fs.readFileSync(f.rootFile, "utf8"), originalRootSettings);
    assert.equal(f.rootConfig.load().path, f.first);
});

test("A failed root persistence operation does not publish temporary authorization", t => {
    const f = fixture(t);

    const session = createRootSession({
        rootConfig: {
            load: () => f.rootConfig.load(),
            save() {
                throw new Error("Simulated persistence failure");
            }
        },
        authorization: f.authorization
    });

    const before = session.load();

    assert.throws(() => session.selectManual(f.second), /Simulated persistence failure/);

    assert.deepEqual(session.load(), before);
    assert.deepEqual(f.authorization.list().temporary, []);
});

test("Invalid manual selections leave active state and saved preferences unchanged", t => {
    const f = fixture(t);
    const session = f.createSession();

    session.selectManual(f.first);

    const before = session.load();
    const grants = f.authorization.list();
    const saved = fs.readFileSync(f.rootFile, "utf8");

    for (const invalid of ["", null, path.join(f.directory, "missing")]) {
        assert.throws(() => session.selectManual(invalid));
    }

    assert.deepEqual(session.load(), before);
    assert.deepEqual(f.authorization.list(), grants);
    assert.equal(fs.readFileSync(f.rootFile, "utf8"), saved);
});

test("Repeated root loading restores the current instance state without granting access", t => {
    const f = fixture(t);
    const session = f.createSession();

    f.config.add(f.second);

    session.applySwitch(f.authorization.resolveSwitch(f.second));

    const snapshot = session.load();
    snapshot.path = f.third;

    assert.equal(session.load().path, f.second);
    assert.equal(session.load().source, "agent");
    assert.deepEqual(f.authorization.list().temporary, []);

    // A renderer reload cannot accidentally reapply the startup root.
    assert.equal(session.load().path, f.second);
});

test("Independent sessions share saved preferences but not active roots or temporary grants", t => {
    const f = fixture(t);
    const first = f.createSession();

    first.selectManual(f.first);
    f.config.add(f.second);

    const other = f.createOtherSession();

    assert.equal(other.session.load().path, f.first);
    assert.deepEqual(other.authorization.list().temporary, []);

    other.session.selectManual(f.third);

    assert.equal(first.load().path, f.first);
    assert.equal(other.session.load().path, f.third);

    assert.deepEqual(f.authorization.list().temporary, [f.first]);
    assert.deepEqual(other.authorization.list().temporary, [f.third]);

    first.applySwitch(f.authorization.resolveSwitch(f.second));

    assert.equal(first.load().path, f.second);
    assert.equal(other.session.load().path, f.third);
    assert.equal(f.rootConfig.load().path, f.third);

    const restarted = f.createOtherSession();

    assert.equal(restarted.session.load().path, f.third);
    assert.deepEqual(restarted.authorization.list().temporary, []);
    assert.deepEqual(restarted.authorization.list().permanent, [f.second]);
});

test("Temporary authorization capacity is checked before modifying saved preferences", t => {
    const f = fixture(t);
    const session = f.createSession();

    session.selectManual(f.first);

    for (let index = 1; index < MAX_ROOTS; index++) {
        const directory = path.join(f.directory, `grant-${index}`);

        fs.mkdirSync(directory);
        f.authorization.grantTemporary(directory);
    }

    const before = session.load();
    const saved = fs.readFileSync(f.rootFile, "utf8");

    assert.throws(() => session.selectManual(f.second), /temporary roots may be granted/);

    assert.deepEqual(session.load(), before);
    assert.equal(fs.readFileSync(f.rootFile, "utf8"), saved);

    // Re-selecting an already authorized root does not consume capacity.
    assert.equal(session.selectManual(f.first), f.first);
    assert.equal(f.authorization.list().temporary.length, MAX_ROOTS);
});

test("Invalid internal transitions do not modify session state", t => {
    const f = fixture(t);
    const session = f.createSession();

    const before = session.load();

    for (const invalid of [null, "", ".", "relative/path"]) {
        assert.throws(() => session.applySwitch(invalid), /Invalid execution root transition/);
    }

    assert.deepEqual(session.load(), before);
    assert.deepEqual(f.authorization.list().temporary, []);
});