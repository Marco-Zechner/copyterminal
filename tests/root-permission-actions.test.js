const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createRootPermissionActions } = require("../root-permission-actions");
const { createAllowedRootsConfig, createRootAuthorization } = require("../allowed-roots");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-root-permissions-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function createDirectory(name) {
        const folder = path.join(directory, name);

        fs.mkdirSync(folder);

        return fs.realpathSync.native(folder);
    }

    const first = createDirectory("first");
    const second = createDirectory("second");
    const third = createDirectory("third");

    const file = path.join(directory, "allowed-roots.json");
    const config = createAllowedRootsConfig(file);
    const authorization = createRootAuthorization({ config });

    let selection = first;
    let closing = false;
    let pickerCalls = 0;

    const actions = createRootPermissionActions({
        config, authorization,
        async chooseDirectory() {
            pickerCalls++;
            return selection;
        },
        isClosing: () => closing
    });

    return {
        first, second, third, file, config, authorization, actions,
        select: value => { selection = value; },
        close: () => { closing = true; },
        pickerCalls: () => pickerCalls
    };
}

test("Authorization management lists distinct permanent and temporary grants", t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.authorization.grantTemporary(f.second);

    assert.deepEqual(f.actions.load(), {
        ok: true,
        permanent: [f.first],
        temporary: [f.second]
    });
});

test("Permanent additions use the directory selected by the native picker", async t => {
    const f = fixture(t);

    f.select(f.second);

    // Unexpected caller arguments cannot supply a destination.
    const result = await f.actions.addPermanent(f.third);

    assert.equal(f.pickerCalls(), 1);
    assert.deepEqual(result, {
        ok: true,
        permanent: [f.second],
        temporary: []
    });

    assert.deepEqual(f.config.load(), [f.second]);
    assert.throws(() => f.authorization.resolveSwitch(f.third), /Root switch denied/);
});

test("Cancelling the permanent root picker does not change authorizations", async t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.authorization.grantTemporary(f.second);

    const before = f.actions.load();

    f.select(null);

    assert.deepEqual(await f.actions.addPermanent(), {
        ...before, cancelled: true
    });

    assert.deepEqual(f.actions.load(), before);
});

test("Removing permanent permission does not revoke overlapping temporary permission", t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.authorization.grantTemporary(f.first);

    assert.deepEqual(f.actions.remove("permanent", f.first), {
        ok: true,
        permanent: [],
        temporary: [f.first]
    });

    assert.equal(f.authorization.resolveSwitch(f.first), f.first);
});

test("Temporary revocation remains local and does not alter permanent configuration", t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.authorization.grantTemporary(f.second);

    const other = createRootAuthorization({
        config: createAllowedRootsConfig(f.file)
    });

    other.grantTemporary(f.second);

    const before = fs.readFileSync(f.file, "utf8");

    assert.deepEqual(f.actions.remove("temporary", f.second), {
        ok: true,
        permanent: [f.first],
        temporary: []
    });

    assert.equal(fs.readFileSync(f.file, "utf8"), before);
    assert.throws(() => f.authorization.resolveSwitch(f.second), /Root switch denied/);
    assert.equal(other.resolveSwitch(f.second), f.second);
});

test("Unknown scopes and invalid destinations cannot create or remove grants", async t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.authorization.grantTemporary(f.second);

    const before = f.actions.load();

    assert.throws(() => f.actions.remove("unknown", f.first), /Unknown root authorization scope/);
    assert.throws(() => f.actions.remove("permanent", "."), /absolute/);
    assert.throws(() => f.actions.remove("temporary", "."), /absolute/);

    f.select(".");

    await assert.rejects(() => f.actions.addPermanent(), /absolute/);

    assert.deepEqual(f.actions.load(), before);
});

test("Reload reflects permanent changes made by another application instance", t => {
    const f = fixture(t);
    const other = createAllowedRootsConfig(f.file);

    other.add(f.first);

    assert.deepEqual(f.actions.load().permanent, [f.first]);

    other.add(f.second);
    other.remove(f.first);

    assert.deepEqual(f.actions.load().permanent, [f.second]);
});

test("Shutdown prevents new permission modifications", async t => {
    const f = fixture(t);

    f.config.add(f.first);
    f.close();

    await assert.rejects(() => f.actions.addPermanent(), /closing/);
    assert.throws(() => f.actions.remove("permanent", f.first), /closing/);

    assert.equal(f.pickerCalls(), 0);
    assert.deepEqual(f.actions.load().permanent, [f.first]);
});

test("Shutdown during an open directory picker prevents publication of a new grant", async t => {
    const f = fixture(t);

    let resolvePicker;
    let closing = false;

    const actions = createRootPermissionActions({
        config: f.config, authorization: f.authorization,
        chooseDirectory: () => new Promise(resolve => {
            resolvePicker = resolve;
        }),
        isClosing: () => closing
    });

    const pending = actions.addPermanent();

    closing = true;
    resolvePicker(f.first);

    await assert.rejects(pending, /closing/);

    assert.deepEqual(actions.load(), {
        ok: true, permanent: [], temporary: []
    });
});