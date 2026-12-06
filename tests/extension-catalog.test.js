const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { REQUIRED_DOCUMENTS } = require("../extensions/metadata");
const { RESERVED_TOOL_IDS, buildExtensionCatalog } = require("../extensions/catalog");
const { toolNames, topicNames } = require("../agent/tools/registry");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-catalog-"));
    const root = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function storage(kind) {
        const directory = path.join(root, kind);
        fs.mkdirSync(directory, { recursive: true });
        return directory;
    }

    function extension(kind, relativePath, id, definition = {}) {
        const directory = path.join(storage(kind), relativePath);
        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind, id, definition
        }));

        for (const file of REQUIRED_DOCUMENTS[kind]) {
            fs.writeFileSync(path.join(directory, file), "# Example");
        }

        return directory;
    }

    function catalog(kind = "tools", options) {
        return buildExtensionCatalog(kind, storage(kind), options);
    }

    return { root, storage, extension, catalog };
}

test("Catalog combines discovered candidates and validated metadata in deterministic order", async t => {
    const f = fixture(t);

    f.extension("tools", "z-folder/first", "first");
    f.extension("tools", "a-folder/second", "second");

    const result = await f.catalog();

    assert.equal(result.complete, true);
    assert.equal(result.status, "ready");

    assert.deepEqual(result.entries.map(entry => ({
        relativePath: entry.relativePath,
        identity: entry.identity,
        status: entry.status
    })), [
        {
            relativePath: "a-folder/second",
            identity: "tools:second",
            status: "metadata-ready"
        },
        {
            relativePath: "z-folder/first",
            identity: "tools:first",
            status: "metadata-ready"
        }
    ]);

    for (const entry of result.entries) {
        assert.deepEqual(entry.diagnostics, []);
        assert.equal(Object.hasOwn(entry, "trusted"), false);
        assert.equal(Object.hasOwn(entry, "executable"), false);
    }
});

test("Every candidate sharing a valid identity is marked as conflicting", async t => {
    const f = fixture(t);

    f.extension("tools", "z-folder/tool", "duplicate");
    f.extension("tools", "a-folder/tool", "duplicate");
    f.extension("tools", "middle", "unrelated");
    f.extension("tools", "third", "duplicate");

    const result = await f.catalog();
    const conflicting = result.entries.filter(entry => entry.identity === "tools:duplicate");

    assert.equal(conflicting.length, 3);

    for (const entry of conflicting) {
        assert.equal(entry.status, "conflict");
        assert.equal(entry.diagnostics.length, 1);
        assert.equal(entry.diagnostics[0].code, "DUPLICATE_ID");
        assert.deepEqual(entry.diagnostics[0].locations, [
            "a-folder/tool", "third", "z-folder/tool"
        ]);
    }

    assert.equal(result.entries.find(entry => entry.identity === "tools:unrelated").status,
        "metadata-ready");
});

test("Reserved tool IDs are derived from the authoritative built-in registry", async t => {
    const f = fixture(t);
    const expected = [...new Set([...toolNames, ...topicNames])].sort();

    assert.deepEqual(RESERVED_TOOL_IDS, expected);
    assert.equal(Object.isFrozen(RESERVED_TOOL_IDS), true);

    for (const id of expected) {
        f.extension("tools", `custom-${id}`, id);
    }

    const result = await f.catalog();

    assert.equal(result.entries.length, expected.length);

    for (const entry of result.entries) {
        assert.equal(entry.status, "reserved");
        assert.equal(entry.diagnostics[0].code, "RESERVED_ID");
    }
});

test("Duplicate reserved tool IDs retain both diagnostics", async t => {
    const f = fixture(t);

    f.extension("tools", "first", "write");
    f.extension("tools", "second", "write");

    const result = await f.catalog();

    for (const entry of result.entries) {
        assert.equal(entry.status, "reserved");
        assert.deepEqual(entry.diagnostics.map(item => item.code), [
            "RESERVED_ID", "DUPLICATE_ID"
        ]);
    }
});

test("Extension kinds have independent identity namespaces", async t => {
    const f = fixture(t);

    f.extension("tools", "tool", "github");
    f.extension("skills", "skill", "github");
    f.extension("reminders", "reminder", "github");

    for (const kind of ["tools", "skills", "reminders"]) {
        const result = await f.catalog(kind);

        assert.equal(result.entries.length, 1);
        assert.equal(result.entries[0].identity, `${kind}:github`);
        assert.equal(result.entries[0].status, "metadata-ready");
    }

    f.extension("skills", "writing-skill", "write");
    f.extension("reminders", "help-reminder", "help");

    assert.equal((await f.catalog("skills")).entries.find(entry =>
        entry.identity === "skills:write").status, "metadata-ready");

    assert.equal((await f.catalog("reminders")).entries.find(entry =>
        entry.identity === "reminders:help").status, "metadata-ready");
});

test("Identity conflicts are also detected for skills and reminders", async t => {
    const f = fixture(t);

    for (const kind of ["skills", "reminders"]) {
        f.extension(kind, "first", "duplicate");
        f.extension(kind, "second", "duplicate");

        const result = await f.catalog(kind);

        assert.equal(result.entries.length, 2);

        for (const entry of result.entries) {
            assert.equal(entry.status, "conflict");
            assert.equal(entry.diagnostics[0].code, "DUPLICATE_ID");
        }
    }
});

test("Invalid extensions retain diagnostics without acquiring a validated identity", async t => {
    const f = fixture(t);

    const malformed = f.extension("tools", "broken-json", "shared");
    const incomplete = f.extension("tools", "missing-help", "shared");

    f.extension("tools", "valid", "shared");

    fs.writeFileSync(path.join(malformed, "extension.json"), "{broken");
    fs.unlinkSync(path.join(incomplete, "help.md"));

    const result = await f.catalog();
    const byPath = new Map(result.entries.map(entry => [entry.relativePath, entry]));

    assert.equal(byPath.get("broken-json").status, "invalid");
    assert.equal(byPath.get("broken-json").identity, null);
    assert.equal(byPath.get("broken-json").diagnostics[0].code, "INVALID_JSON");

    assert.equal(byPath.get("missing-help").status, "invalid");
    assert.equal(byPath.get("missing-help").identity, null);
    assert.equal(byPath.get("missing-help").diagnostics[0].code, "MISSING_FILE");

    assert.equal(byPath.get("valid").status, "metadata-ready");

    fs.writeFileSync(path.join(incomplete, "help.md"), "# Repaired");

    const refreshed = await f.catalog();
    const conflicting = refreshed.entries.filter(entry => entry.identity === "tools:shared");

    assert.equal(conflicting.length, 2);
    assert.ok(conflicting.every(entry => entry.status === "conflict"));
    assert.equal(byPath.get("valid").status, "metadata-ready");
});

test("Incomplete discovery does not publish partially validated entries", async t => {
    const f = fixture(t);

    f.extension("tools", "first", "example");
    f.extension("tools", "second", "example");

    const result = await f.catalog("tools", {
        limits: { maxCandidates: 1 }
    });

    assert.equal(result.complete, false);
    assert.equal(result.status, "incomplete");
    assert.deepEqual(result.entries, []);
    assert.equal(result.diagnostics[0].code, "CANDIDATE_LIMIT");
});

test("Missing roots produce empty catalogs without creating directories", async t => {
    const f = fixture(t);
    const missing = path.join(f.root, "missing");

    const result = await buildExtensionCatalog("tools", missing);

    assert.equal(result.status, "missing");
    assert.equal(result.complete, true);
    assert.deepEqual(result.entries, []);
    assert.equal(fs.existsSync(missing), false);
});

test("Catalog construction preserves extension boundaries and does not execute implementations", async t => {
    const f = fixture(t);

    const outer = f.extension("tools", "outer", "outer", {
        entryPoint: "implementation.js"
    });

    f.extension("tools", "outer/nested", "nested");

    const sentinel = path.join(f.root, "executed.txt");

    fs.writeFileSync(path.join(outer, "implementation.js"),
        `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "executed");`);

    const result = await f.catalog();

    assert.deepEqual(result.entries.map(entry => entry.identity), ["tools:outer"]);
    assert.equal(fs.existsSync(sentinel), false);
});

test("Moving an extension retains its declared identity without mutating earlier snapshots", async t => {
    const f = fixture(t);
    const initialPath = f.extension("tools", "original", "portable-tool");

    const initial = await f.catalog();

    fs.renameSync(initialPath, path.join(f.storage("tools"), "renamed"));

    const updated = await f.catalog();

    assert.equal(initial.entries[0].identity, updated.entries[0].identity);
    assert.equal(initial.entries[0].relativePath, "original");
    assert.equal(updated.entries[0].relativePath, "renamed");
});

test("Removing a duplicate resolves the catalog conflict without implicitly granting trust", async t => {
    const f = fixture(t);

    f.extension("tools", "first", "duplicate");
    const second = f.extension("tools", "second", "duplicate");

    const initial = await f.catalog();

    assert.ok(initial.entries.every(entry => entry.status === "conflict"));

    fs.rmSync(second, { recursive: true });

    const updated = await f.catalog();

    assert.equal(updated.entries.length, 1);
    assert.equal(updated.entries[0].status, "metadata-ready");
    assert.deepEqual(updated.entries[0].diagnostics, []);
    assert.equal(Object.hasOwn(updated.entries[0], "trusted"), false);
    assert.equal(Object.hasOwn(updated.entries[0], "executable"), false);

    assert.ok(initial.entries.every(entry => entry.status === "conflict"));
});

test("Catalog snapshots, entries and collision diagnostics are immutable", async t => {
    const f = fixture(t);

    f.extension("tools", "first", "duplicate");
    f.extension("tools", "second", "duplicate");

    const result = await f.catalog();
    const entry = result.entries[0];

    for (const value of [
        result,
        result.entries,
        result.diagnostics,
        result.statistics,
        entry,
        entry.manifest,
        entry.manifest.definition,
        entry.documents,
        entry.diagnostics,
        entry.diagnostics[0],
        entry.diagnostics[0].locations
    ]) {
        assert.equal(Object.isFrozen(value), true);
    }
});