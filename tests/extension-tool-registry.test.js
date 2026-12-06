const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { buildExtensionCatalog, RESERVED_TOOL_IDS } = require("../extensions/catalog");
const { INTERNAL_TOOL_IDS, isReservedToolId } = require("../extensions/tool-names");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { parse } = require("../agent/parser");
const { toolNames, topicNames } = require("../agent/tools/registry");

function definition(overrides = {}) {
    return {
        description: "Test dynamic tool registry.",
        runtime: "node",
        entrypoint: "index.cjs",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "value", type: "string", required: true }
        ],
        payload: "none",
        ...overrides
    };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-registry-"));
    const root = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function tool(relativePath, id, schema = definition()) {
        const directory = path.join(root, relativePath);

        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: schema
        }));
        fs.writeFileSync(path.join(directory, "help.md"), "# Test tool");
        fs.writeFileSync(path.join(directory, "index.cjs"), [
            'throw new Error("Implementation must not execute during registry validation.");'
        ].join("\n"));

        return directory;
    }

    function catalog(options = {}) {
        return buildExtensionCatalog("tools", root, options);
    }

    async function snapshot(options = {}) {
        return buildToolRegistrySnapshot(await catalog(), options);
    }

    return { root, tool, catalog, snapshot };
}

function candidate(snapshot, id) {
    const found = snapshot.entries.find(item => item.entry.manifest?.id === id);

    assert.ok(found, `Missing tool candidate: ${id}`);

    return found;
}

test("Public and internal reserved names share one authoritative policy", () => {
    assert.deepEqual(RESERVED_TOOL_IDS, [...new Set([...toolNames, ...topicNames])].sort());

    for (const name of [...RESERVED_TOOL_IDS, ...INTERNAL_TOOL_IDS]) {
        assert.equal(isReservedToolId(name), true);

        assert.throws(() => parse("", new Set(toolNames), new Map([
            [name, definition()]
        ])), /Conflicting or reserved dynamic tool name/);
    }

    assert.equal(isReservedToolId("example-tool"), false);
});

test("Catalog construction reserves internal parser module names as well as built-in tool names", async t => {
    const f = fixture(t);

    for (const name of INTERNAL_TOOL_IDS) {
        f.tool(name, name);
    }

    const catalog = await f.catalog();

    assert.equal(catalog.entries.length, INTERNAL_TOOL_IDS.length);

    for (const entry of catalog.entries) {
        assert.equal(entry.status, "reserved");
        assert.ok(entry.diagnostics.some(item => item.code === "RESERVED_ID"));
    }
});

test("Tool registry validates complete definitions without loading implementation code", async t => {
    const f = fixture(t);

    f.tool("organization/example", "example");

    const catalog = await f.catalog();
    const snapshot = await buildToolRegistrySnapshot(catalog);
    const item = candidate(snapshot, "example");

    assert.equal(snapshot.complete, true);
    assert.equal(snapshot.platform, process.platform);
    assert.equal(item.status, "definition-ready");
    assert.equal(item.definition.entrypoint, "index.cjs");
    assert.equal(item.definition.arguments[0].required, true);
    assert.equal(item.entry, catalog.entries[0]);
    assert.equal(item.entry.status, "metadata-ready");

    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(snapshot.entries));
    assert.ok(Object.isFrozen(item));
    assert.ok(Object.isFrozen(item.definition));
    assert.ok(Object.isFrozen(item.definition.arguments));
    assert.ok(Object.isFrozen(item.diagnostics));

    assert.equal(Object.hasOwn(item, "run"), false);
    assert.equal(Object.hasOwn(item, "enabled"), false);
});

test("Invalid definitions and missing entrypoints do not hide other valid candidates", async t => {
    const f = fixture(t);

    f.tool("valid", "valid");
    f.tool("invalid-schema", "invalid-schema", definition({ runtime: "unsupported" }));

    const missing = f.tool("missing", "missing");
    fs.unlinkSync(path.join(missing, "index.cjs"));

    const snapshot = await f.snapshot();

    assert.equal(snapshot.complete, true);

    const valid = candidate(snapshot, "valid");
    const invalid = candidate(snapshot, "invalid-schema");
    const absent = candidate(snapshot, "missing");

    assert.equal(valid.status, "definition-ready");
    assert.equal(invalid.status, "invalid-definition");
    assert.equal(invalid.definition, null);
    assert.ok(invalid.diagnostics.some(item => item.code === "INVALID_TOOL_DEFINITION"));

    assert.equal(absent.status, "invalid-definition");
    assert.equal(absent.definition, null);
    assert.ok(absent.diagnostics.some(item => item.code === "MISSING_FILE" && item.file === "index.cjs"));
});

test("Unsupported platforms retain validated metadata without becoming ready candidates", async t => {
    const f = fixture(t);

    f.tool("windows", "windows", definition({ platforms: ["win32"] }));
    f.tool("linux", "linux", definition({ platforms: ["linux"] }));

    const windows = await f.snapshot({ platform: "win32" });
    const linux = await f.snapshot({ platform: "linux" });

    assert.equal(candidate(windows, "windows").status, "definition-ready");
    assert.equal(candidate(windows, "linux").status, "platform-unavailable");
    assert.equal(candidate(linux, "linux").status, "definition-ready");
    assert.equal(candidate(linux, "windows").status, "platform-unavailable");

    const unavailable = candidate(windows, "linux");

    assert.deepEqual(unavailable.definition.platforms, ["linux"]);
    assert.ok(unavailable.diagnostics.some(item => item.code === "TOOL_PLATFORM_UNAVAILABLE"));
});

test("Conflicting, reserved and malformed catalog entries cannot become validated candidates", async t => {
    const f = fixture(t);

    f.tool("first", "duplicate");
    f.tool("second", "duplicate");
    f.tool("reserved", "echo");

    const malformed = f.tool("malformed", "malformed");

    fs.writeFileSync(path.join(malformed, "extension.json"), "{broken");

    const snapshot = await f.snapshot();

    assert.equal(snapshot.entries.length, 4);
    assert.equal(snapshot.entries.filter(item => item.status === "conflict").length, 2);
    assert.equal(snapshot.entries.filter(item => item.status === "reserved").length, 1);
    assert.equal(snapshot.entries.filter(item => item.status === "invalid").length, 1);

    for (const item of snapshot.entries) {
        assert.equal(item.definition, null);
        assert.ok(item.diagnostics.length > 0);
    }
});

test("Incomplete catalogs never publish partially validated registry entries", async t => {
    const f = fixture(t);

    f.tool("first", "first");
    f.tool("second", "second");

    const catalog = await f.catalog({ limits: { maxEntries: 1 } });

    assert.equal(catalog.complete, false);
    assert.equal(catalog.diagnostics[0].code, "ENTRY_LIMIT");

    const snapshot = await buildToolRegistrySnapshot(catalog);

    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.status, "incomplete");
    assert.deepEqual(snapshot.entries, []);
    assert.deepEqual(snapshot.diagnostics, catalog.diagnostics);
});

test("A missing configured root yields an empty snapshot without creating the directory", async t => {
    const f = fixture(t);
    const missing = path.join(f.root, "missing");

    const snapshot = await buildToolRegistrySnapshot(
        await buildExtensionCatalog("tools", missing)
    );

    assert.equal(snapshot.complete, true);
    assert.equal(snapshot.status, "missing");
    assert.deepEqual(snapshot.entries, []);
    assert.equal(fs.existsSync(missing), false);
});

test("Registry refresh observes changes without mutating earlier snapshots", async t => {
    const f = fixture(t);

    const initial = await f.snapshot();

    const directory = f.tool("example", "example");
    const created = await f.snapshot();

    assert.equal(candidate(created, "example").status, "definition-ready");

    f.tool("example", "example", definition({
        description: "Updated tool definition.",
        payload: "text"
    }));

    const modified = await f.snapshot();

    assert.equal(candidate(modified, "example").definition.payload, "text");
    assert.equal(candidate(modified, "example").definition.description, "Updated tool definition.");
    assert.equal(candidate(created, "example").definition.payload, "none");

    fs.rmSync(directory, { recursive: true });

    const removed = await f.snapshot();

    assert.deepEqual(removed.entries, []);
    assert.deepEqual(initial.entries, []);
    assert.equal(candidate(created, "example").status, "definition-ready");
});

test("Tool registry rejects unrelated catalogs and unsupported platforms", async t => {
    const f = fixture(t);

    for (const invalid of [null, {}, { kind: "skills", entries: [], complete: true }]) {
        await assert.rejects(buildToolRegistrySnapshot(invalid), /Expected a tools extension catalog/);
    }

    await assert.rejects(f.snapshot({ platform: "darwin" }), /Unsupported tool registry platform/);
});