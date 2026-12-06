const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { EXTENSION_KINDS } = require("../extensions/config");
const { MANIFEST_NAME, discoverExtensionRoot } = require("../extensions/discovery");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-discovery-"));
    const root = path.join(fs.realpathSync.native(directory), "extensions");

    fs.mkdirSync(root);

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function folder(relativePath) {
        const location = path.join(root, relativePath);
        fs.mkdirSync(location, { recursive: true });
        return location;
    }

    function extension(relativePath, manifest = "{}") {
        const location = folder(relativePath);
        fs.writeFileSync(path.join(location, MANIFEST_NAME), manifest);
        return location;
    }

    function discover(options) {
        return discoverExtensionRoot("tools", root, options);
    }

    return { directory, root, folder, extension, discover };
}

function candidatePaths(snapshot) {
    return snapshot.candidates.map(candidate => candidate.relativePath);
}

test("An empty extension root produces a complete empty catalog", async t => {
    const f = fixture(t);
    const snapshot = await f.discover();

    assert.equal(snapshot.status, "ready");
    assert.equal(snapshot.complete, true);
    assert.deepEqual(snapshot.candidates, []);
    assert.deepEqual(snapshot.diagnostics, []);
    assert.equal(snapshot.statistics.visitedDirectories, 1);
});

test("The same discovery infrastructure supports tools, skills and reminders", async t => {
    const f = fixture(t);

    f.extension("example");

    for (const kind of EXTENSION_KINDS) {
        const snapshot = await discoverExtensionRoot(kind, f.root);

        assert.equal(snapshot.kind, kind);
        assert.equal(snapshot.candidates[0].kind, kind);
        assert.deepEqual(candidatePaths(snapshot), ["example"]);
    }
});

test("Organizational directories are searched recursively in deterministic order", async t => {
    const f = fixture(t);

    f.extension("z-last");
    f.extension("utilities/inspect-image");
    f.extension("utilities/github/create-release");
    f.extension("a-first");

    const snapshot = await f.discover();

    assert.deepEqual(candidatePaths(snapshot), [
        "a-first",
        "utilities/github/create-release",
        "utilities/inspect-image",
        "z-last"
    ]);

    for (const candidate of snapshot.candidates) {
        assert.equal(candidate.regularManifest, true);
        assert.equal(candidate.manifestPath, path.join(candidate.directory, MANIFEST_NAME));
        assert.equal(path.isAbsolute(candidate.directory), true);
    }
});

test("Nested extensions are not discovered within an extension boundary", async t => {
    const f = fixture(t);

    f.extension("tool1");
    f.extension("subfolder/tool3");
    f.extension("tool5");
    f.extension("tool5/tool6NotValid");
    f.extension("tool5/implementation/more/nested");

    const snapshot = await f.discover();

    assert.deepEqual(candidatePaths(snapshot), ["subfolder/tool3", "tool1", "tool5"]);
    assert.equal(snapshot.statistics.visitedDirectories, 5);
});

test("Malformed manifest contents still establish a discovery boundary", async t => {
    const f = fixture(t);

    f.extension("broken", "{not valid JSON");
    f.extension("broken/nested");
    f.extension("ordinary");

    const snapshot = await f.discover();

    assert.equal(snapshot.complete, true);
    assert.deepEqual(candidatePaths(snapshot), ["broken", "ordinary"]);
    assert.equal(snapshot.candidates[0].regularManifest, true);

    // Content validation belongs to the metadata validation layer.
    assert.deepEqual(snapshot.diagnostics, []);
});

test("Ordinary script and documentation files do not register an extension", async t => {
    const f = fixture(t);
    const location = f.folder("ordinary");

    fs.writeFileSync(path.join(location, "help.md"), "# Not an extension");
    fs.writeFileSync(path.join(location, "implementation.js"), "throw new Error('must not execute');");

    const snapshot = await f.discover();

    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.complete, true);
});

test("Discovery does not load or execute implementation files", async t => {
    const f = fixture(t);
    const location = f.extension("tool");

    const sentinel = path.join(f.directory, "executed.txt");

    fs.writeFileSync(path.join(location, "implementation.js"),
        `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "executed");`);

    const snapshot = await f.discover();

    assert.deepEqual(candidatePaths(snapshot), ["tool"]);
    assert.equal(fs.existsSync(sentinel), false);
});

test("A directory occupying the manifest filename is invalid but remains a boundary", async t => {
    const f = fixture(t);

    f.folder("broken/extension.json");
    f.extension("broken/nested");
    f.extension("working");

    const snapshot = await f.discover();

    assert.equal(snapshot.complete, true);
    assert.deepEqual(candidatePaths(snapshot), ["broken", "working"]);
    assert.equal(snapshot.candidates[0].regularManifest, false);
    assert.equal(snapshot.diagnostics[0].code, "INVALID_MANIFEST_ENTRY");
    assert.equal(snapshot.diagnostics[0].relativePath, "broken/extension.json");
});

test("Directory symlinks and junctions are not traversed", async t => {
    const f = fixture(t);

    const external = path.join(f.directory, "external");
    fs.mkdirSync(external);
    fs.writeFileSync(path.join(external, MANIFEST_NAME), "{}");

    f.extension("working");

    fs.symlinkSync(external, path.join(f.root, "external-alias"),
        process.platform === "win32" ? "junction" : "dir");

    fs.symlinkSync(f.root, path.join(f.root, "loop"),
        process.platform === "win32" ? "junction" : "dir");

    const snapshot = await f.discover();

    assert.deepEqual(candidatePaths(snapshot), ["working"]);
    assert.equal(snapshot.statistics.skippedLinks, 2);
    assert.equal(snapshot.complete, true);
});

test("A manifest directory symlink is rejected without discovering nested extensions", async t => {
    const f = fixture(t);
    const broken = f.folder("broken");

    const target = path.join(f.directory, "manifest-target");
    fs.mkdirSync(target);

    fs.symlinkSync(target, path.join(broken, MANIFEST_NAME),
        process.platform === "win32" ? "junction" : "dir");

    f.extension("broken/nested");

    const snapshot = await f.discover();

    assert.deepEqual(candidatePaths(snapshot), ["broken"]);
    assert.equal(snapshot.candidates[0].regularManifest, false);
    assert.equal(snapshot.diagnostics[0].code, "INVALID_MANIFEST_ENTRY");
});

test("A missing root is reported without creating directories", async t => {
    const f = fixture(t);

    fs.rmdirSync(f.root);

    const snapshot = await f.discover();

    assert.equal(snapshot.status, "missing");
    assert.equal(snapshot.complete, true);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(fs.existsSync(f.root), false);
});

test("An ordinary file cannot be used as an extension root", async t => {
    const f = fixture(t);

    fs.rmdirSync(f.root);
    fs.writeFileSync(f.root, "not a directory");

    const snapshot = await f.discover();

    assert.equal(snapshot.status, "incomplete");
    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "INVALID_ROOT");
});

test("A root redirected through a symbolic link is rejected", async t => {
    const f = fixture(t);

    f.extension("working");

    const alias = path.join(f.directory, "root-alias");

    fs.symlinkSync(f.root, alias,
        process.platform === "win32" ? "junction" : "dir");

    const snapshot = await discoverExtensionRoot("tools", alias);

    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "INVALID_ROOT");
});

test("The configured root must be a container rather than an extension itself", async t => {
    const f = fixture(t);

    fs.writeFileSync(path.join(f.root, MANIFEST_NAME), "{}");
    f.extension("nested");

    const snapshot = await f.discover();

    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "ROOT_IS_EXTENSION");
});

test("Entry limits prevent incomplete catalogs from being published", async t => {
    const f = fixture(t);

    f.extension("one");
    f.extension("two");
    f.extension("three");

    const snapshot = await f.discover({ limits: { maxEntries: 2 } });

    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.status, "incomplete");
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "ENTRY_LIMIT");
});

test("Candidate limits discard partial discoveries instead of activating a subset", async t => {
    const f = fixture(t);

    f.extension("one");
    f.extension("two");

    const snapshot = await f.discover({ limits: { maxCandidates: 1 } });

    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "CANDIDATE_LIMIT");
});

test("Directory depth limits discard partial discoveries", async t => {
    const f = fixture(t);

    f.extension("a-valid");
    f.extension("z-folder/deep");

    const snapshot = await f.discover({ limits: { maxDepth: 1 } });

    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.candidates, []);
    assert.equal(snapshot.diagnostics[0].code, "DEPTH_LIMIT");
});

test("Implementation contents do not consume traversal depth or entry budgets", async t => {
    const f = fixture(t);
    const location = f.extension("tool");

    for (let i = 0; i < 10; i++) {
        fs.writeFileSync(path.join(location, `file-${i}.js`), "");
    }

    f.extension("tool/deep/implementation/ignored");

    const snapshot = await f.discover({
        limits: { maxEntries: 1, maxDepth: 1, maxCandidates: 1 }
    });

    assert.equal(snapshot.complete, true);
    assert.deepEqual(candidatePaths(snapshot), ["tool"]);
    assert.equal(snapshot.statistics.visitedEntries, 1);
});

test("Fresh discovery observes creation, renaming and deletion without restarting", async t => {
    const f = fixture(t);

    f.extension("first");

    const initial = await f.discover();

    fs.renameSync(path.join(f.root, "first"), path.join(f.root, "renamed"));
    f.extension("second");

    const updated = await f.discover();

    assert.deepEqual(candidatePaths(initial), ["first"]);
    assert.deepEqual(candidatePaths(updated), ["renamed", "second"]);

    fs.unlinkSync(path.join(f.root, "renamed", MANIFEST_NAME));

    const final = await f.discover();

    assert.deepEqual(candidatePaths(final), ["second"]);
    assert.deepEqual(candidatePaths(updated), ["renamed", "second"]);
});

test("Discovery results and individual candidate records are immutable", async t => {
    const f = fixture(t);

    f.extension("example");

    const snapshot = await f.discover();

    for (const value of [
        snapshot,
        snapshot.candidates,
        snapshot.candidates[0],
        snapshot.diagnostics,
        snapshot.statistics
    ]) {
        assert.equal(Object.isFrozen(value), true);
    }
});

test("Invalid kinds, paths and discovery limits are rejected", async t => {
    const f = fixture(t);

    await assert.rejects(discoverExtensionRoot("unknown", f.root), /Unknown extension kind/);
    await assert.rejects(discoverExtensionRoot("tools", "relative"), /absolute root/);
    await assert.rejects(discoverExtensionRoot("tools", f.root + "\0"), /absolute root/);

    for (const limits of [
        null,
        [],
        { maxEntries: 0 },
        { maxEntries: Infinity },
        { maxDepth: -1 },
        { maxCandidates: 1.5 },
        { unknown: 10 }
    ]) {
        await assert.rejects(f.discover({ limits }));
    }
});