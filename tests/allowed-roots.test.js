const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { acquireConfigLock } = require("../config-lock");

const {
    isAbsoluteDirectoryPath, resolveAbsoluteDirectory,
    verifyRoot, createAllowedRootsConfig, createRootAuthorization
} = require("../allowed-roots");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-allowed-roots-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const parent = path.join(directory, "projects");
    const first = path.join(parent, "project with spaces ü");
    const child = path.join(first, "src");
    const sibling = path.join(parent, "project with spaces ü-other");
    const second = path.join(parent, "second");
    const external = path.join(directory, "external");

    for (const folder of [child, sibling, second, external]) {
        fs.mkdirSync(folder, { recursive: true });
    }

    const file = path.join(directory, "settings", "allowed-roots.json");
    const config = createAllowedRootsConfig(file);
    const authorization = createRootAuthorization({ config });

    return {
        directory, parent, first, child, sibling, second,
        external, file, config, authorization
    };
}

function canonical(value) {
    return fs.realpathSync.native(value);
}

test("Only fully absolute paths qualify for root operations", t => {
    const { first } = fixture(t);

    assert.equal(isAbsoluteDirectoryPath(first), true);

    for (const value of [
        "", " ", ".", "..", "relative/path", null,
        123, "invalid\0path"
    ]) {
        assert.equal(isAbsoluteDirectoryPath(value), false);
    }

    if (process.platform === "win32") {
        for (const value of [
            "C:", "C:project", "\\project", "/project",
            "\\\\?\\C:\\project", "\\\\.\\C:\\project",
            "\\\\server"
        ]) {
            assert.equal(isAbsoluteDirectoryPath(value), false, value);
        }

        assert.equal(isAbsoluteDirectoryPath("C:\\project"), true);
        assert.equal(isAbsoluteDirectoryPath("C:/project"), true);
        assert.equal(isAbsoluteDirectoryPath("\\\\server\\share"), true);
    }
});

test("Existing absolute directories are resolved canonically", t => {
    const { first, child } = fixture(t);

    assert.equal(resolveAbsoluteDirectory(first), canonical(first));
    assert.equal(resolveAbsoluteDirectory(first + path.sep), canonical(first));

    assert.equal(resolveAbsoluteDirectory(child + path.sep + ".."),
        canonical(first));

    if (process.platform === "win32") {
        assert.equal(resolveAbsoluteDirectory(first.replaceAll("\\", "/")),
            canonical(first));
    }
});

test("Relative, nonexistent and file paths are rejected", t => {
    const { first } = fixture(t);
    const file = path.join(first, "file.txt");

    fs.writeFileSync(file, "not a directory");

    assert.throws(() => resolveAbsoluteDirectory("."), /absolute/);
    assert.throws(() => resolveAbsoluteDirectory(path.join(first, "missing")), /does not exist/);
    assert.throws(() => resolveAbsoluteDirectory(file), /not a directory/);
});

test("Root verification accepts equivalent canonical directory paths", t => {
    const { first, child } = fixture(t);

    assert.equal(verifyRoot(first, first + path.sep), canonical(first));
    assert.equal(verifyRoot(first, child + path.sep + ".."), canonical(first));

    if (process.platform === "win32") {
        const alternate = first.replace(/[a-z]/g, character => character.toUpperCase());

        assert.equal(verifyRoot(first, alternate), canonical(first));
    }
});

test("Failed root verification reports expected and actual roots", t => {
    const { first, second } = fixture(t);

    assert.throws(() => verifyRoot(first, second), error => {
        assert.ok(error.message.includes(first));
        assert.ok(error.message.includes(second));
        assert.match(error.message, /Root verification failed/);

        return true;
    });

    assert.throws(() => verifyRoot(first, "."), /Root verification failed/);
});

test("New instances begin without permanent or temporary authorizations", t => {
    const { config, authorization, file, first } = fixture(t);

    assert.deepEqual(config.load(), []);
    assert.deepEqual(authorization.list(), { permanent: [], temporary: [] });
    assert.equal(fs.existsSync(file), false);
    assert.throws(() => authorization.resolveSwitch(first), /Root switch denied/);
});

test("Permanent authorizations survive recreation and do not duplicate canonical aliases", t => {
    const { config, authorization, file, first, child, second } = fixture(t);

    config.add(first);
    config.add(first + path.sep);
    config.add(child + path.sep + "..");
    config.add(second);

    assert.deepEqual(config.load(), [canonical(first), canonical(second)]);

    const restored = createRootAuthorization({
        config: createAllowedRootsConfig(file)
    });

    assert.deepEqual(restored.list(), {
        permanent: [canonical(first), canonical(second)],
        temporary: []
    });

    assert.equal(authorization.resolveSwitch(first), canonical(first));
    assert.equal(restored.resolveSwitch(second), canonical(second));

    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
        version: 1,
        roots: [canonical(first), canonical(second)]
    });
});

test("An allowed directory authorizes its descendants and return to the allowed parent", t => {
    const { authorization, first, child } = fixture(t);

    authorization.grantTemporary(first);

    assert.equal(authorization.resolveSwitch(first), canonical(first));
    assert.equal(authorization.resolveSwitch(child), canonical(child));
    assert.equal(authorization.resolveSwitch(first), canonical(first));
});

test("Allowed roots do not authorize their parents, siblings or sibling-prefix paths", t => {
    const { authorization, first, parent, sibling, second, external } = fixture(t);

    authorization.grantTemporary(first);

    for (const candidate of [
        parent, sibling, second, external,
        first + path.sep + "..",
        first + path.sep + ".." + path.sep + path.basename(sibling)
    ]) {
        assert.throws(() => authorization.resolveSwitch(candidate), /Root switch denied/, candidate);
    }
});

test("Authorizing a descendant does not authorize its parent", t => {
    const { authorization, first, child } = fixture(t);

    authorization.grantTemporary(child);

    assert.equal(authorization.resolveSwitch(child), canonical(child));
    assert.throws(() => authorization.resolveSwitch(first), /Root switch denied/);
});

test("Temporary authorizations remain isolated between application sessions", t => {
    const { config, authorization, file, first, second } = fixture(t);

    config.add(second);
    authorization.grantTemporary(first);

    const other = createRootAuthorization({
        config: createAllowedRootsConfig(file)
    });

    assert.deepEqual(other.list(), {
        permanent: [canonical(second)], temporary: []
    });

    assert.throws(() => other.resolveSwitch(first), /Root switch denied/);
    assert.equal(other.resolveSwitch(second), canonical(second));

    assert.equal(authorization.resolveSwitch(first), canonical(first));
    assert.deepEqual(config.load(), [canonical(second)]);
});

test("Revoking a temporary root immediately prevents later switches", t => {
    const { authorization, first, child } = fixture(t);

    const granted = authorization.grantTemporary(first);

    assert.equal(authorization.revokeTemporary(granted), true);
    assert.equal(authorization.revokeTemporary(granted), false);
    assert.deepEqual(authorization.list().temporary, []);
    assert.throws(() => authorization.resolveSwitch(child), /Root switch denied/);
});

test("Permanent revocations from another service affect existing sessions", t => {
    const { authorization, config, file, first, child } = fixture(t);

    const other = createAllowedRootsConfig(file);

    config.add(first);

    assert.equal(authorization.resolveSwitch(child), canonical(child));

    other.remove(canonical(first));

    assert.throws(() => authorization.resolveSwitch(child), /Root switch denied/);
    assert.deepEqual(authorization.list().permanent, []);

    other.add(first);

    assert.equal(authorization.resolveSwitch(child), canonical(child));
});

test("Independent permanent and temporary grants can overlap", t => {
    const { authorization, config, first, child } = fixture(t);

    config.add(first);
    authorization.grantTemporary(first);
    config.remove(canonical(first));

    assert.equal(authorization.resolveSwitch(child), canonical(child));

    authorization.revokeTemporary(canonical(first));

    assert.throws(() => authorization.resolveSwitch(child), /Root switch denied/);
});

test("Root authorization does not follow junction escapes outside allowed directories", t => {
    const { authorization, first, external } = fixture(t);
    const link = path.join(first, "external-link");

    fs.symlinkSync(external, link,
        process.platform === "win32" ? "junction" : "dir");

    authorization.grantTemporary(first);

    assert.equal(resolveAbsoluteDirectory(link), canonical(external));

    assert.throws(() => authorization.resolveSwitch(link), /Root switch denied/);
});

test("A junction into a separately authorized directory uses its canonical destination", t => {
    const { authorization, first, external } = fixture(t);
    const link = path.join(first, "external-link");

    fs.symlinkSync(external, link,
        process.platform === "win32" ? "junction" : "dir");

    authorization.grantTemporary(first);
    authorization.grantTemporary(external);

    assert.equal(authorization.resolveSwitch(link), canonical(external));
});

test("Replacing an allowed directory with a junction does not redirect its grant", t => {
    const { authorization, config, first, external } = fixture(t);

    const oldRoot = canonical(first);

    config.add(first);
    authorization.grantTemporary(first);

    fs.renameSync(first, first + "-moved");

    fs.symlinkSync(external, first,
        process.platform === "win32" ? "junction" : "dir");

    assert.throws(() => authorization.resolveSwitch(external), /Root switch denied/);
    assert.throws(() => authorization.resolveSwitch(first), /Root switch denied/);

    assert.deepEqual(authorization.list(), {
        permanent: [oldRoot], temporary: [oldRoot]
    });

    config.remove(oldRoot);
    authorization.revokeTemporary(oldRoot);

    assert.deepEqual(authorization.list(), { permanent: [], temporary: [] });
});

test("Unavailable stored authorizations remain visible and revocable", t => {
    const { authorization, config, first } = fixture(t);

    const stored = canonical(first);

    config.add(first);
    authorization.grantTemporary(first);

    fs.renameSync(first, first + "-moved");

    assert.deepEqual(authorization.list(), {
        permanent: [stored], temporary: [stored]
    });

    config.remove(stored);
    authorization.revokeTemporary(stored);

    assert.deepEqual(authorization.list(), { permanent: [], temporary: [] });
});

test("Listing authorizations cannot mutate the underlying grants", t => {
    const { authorization, config, first, second } = fixture(t);

    config.add(first);
    authorization.grantTemporary(second);

    const listed = authorization.list();

    listed.permanent.length = 0;
    listed.temporary.length = 0;

    assert.deepEqual(authorization.list(), {
        permanent: [canonical(first)], temporary: [canonical(second)]
    });
});

test("Malformed permanent configuration fails closed and is not overwritten", t => {
    const { authorization, config, file, first, second } = fixture(t);

    config.add(first);
    authorization.grantTemporary(first);

    const malformed = '{"version":1,"roots": ["relative-path"]}';

    fs.writeFileSync(file, malformed);

    assert.throws(() => config.load(), /Invalid allowed roots configuration/);
    assert.throws(() => config.add(second), /Invalid allowed roots configuration/);
    assert.throws(() => config.remove(first), /Invalid allowed roots configuration/);
    assert.throws(() => authorization.resolveSwitch(first), /Invalid allowed roots configuration/);

    assert.equal(fs.readFileSync(file, "utf8"), malformed);
});

test("Permanent updates respect the existing cross-process configuration lock", t => {
    const { config, file, first, second } = fixture(t);

    config.add(first);

    const original = fs.readFileSync(file, "utf8");
    const release = acquireConfigLock(file);

    try {
        assert.throws(() => config.add(second), { code: "CONFIG_LOCK_BUSY" });
        assert.throws(() => config.remove(first), { code: "CONFIG_LOCK_BUSY" });

        assert.equal(fs.readFileSync(file, "utf8"), original);
    } finally {
        release();
    }

    assert.deepEqual(config.add(second), [canonical(first), canonical(second)]);

    assert.deepEqual(fs.readdirSync(path.dirname(file)), [
        path.basename(file)
    ]);
});

test("Invalid permanent and temporary grants cannot change existing permissions", t => {
    const { config, authorization, first, second } = fixture(t);

    config.add(first);
    authorization.grantTemporary(second);

    const original = authorization.list();

    for (const value of [
        ".", null, path.join(first, "missing-directory")
    ]) {
        assert.throws(() => config.add(value));
        assert.throws(() => authorization.grantTemporary(value));
    }

    assert.deepEqual(authorization.list(), original);
});

test("Authorization rejects nonexistent destinations even inside an allowed directory", t => {
    const { authorization, first } = fixture(t);

    authorization.grantTemporary(first);

    assert.throws(() => authorization.resolveSwitch(path.join(first, "missing")),
        /does not exist/);
});

test("Successful authorization does not grant any additional roots", t => {
    const { authorization, first, child, parent } = fixture(t);

    authorization.grantTemporary(first);

    const original = authorization.list();

    authorization.resolveSwitch(child);
    authorization.resolveSwitch(first);

    assert.deepEqual(authorization.list(), original);
    assert.throws(() => authorization.resolveSwitch(parent), /Root switch denied/);
});