const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { buildExtensionCatalog } = require("../extensions/catalog");
const {
    MAX_ARGUMENTS, validateToolDefinition, normalizeToolInvocation, inspectToolDefinition
} = require("../extensions/tool-definition");

function definition(overrides = {}) {
    return {
        description: "Retrieve release information.",
        runtime: "node",
        entrypoint: "index.js",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "repository", type: "string", required: true },
            { name: "limit", type: "integer", default: 5 },
            { name: "includePrereleases", type: "boolean", default: false }
        ],
        payload: "none",
        ...overrides
    };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-definition-"));
    const root = fs.realpathSync.native(temporary);
    const directory = path.join(root, "example");

    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "help.md"), "# Example");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function manifest(value = definition()) {
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id: "example", definition: value
        }));
    }

    async function entry() {
        const catalog = await buildExtensionCatalog("tools", root);
        assert.equal(catalog.entries.length, 1);
        return catalog.entries[0];
    }

    manifest();

    return { root, directory, manifest, entry };
}

test("A valid tool definition becomes an immutable declarative schema", () => {
    const original = definition();
    const schema = validateToolDefinition(original);

    assert.equal(schema.runtime, "node");
    assert.equal(schema.entrypoint, "index.js");
    assert.deepEqual(schema.platforms, ["win32", "linux"]);
    assert.equal(schema.arguments[0].required, true);
    assert.equal(schema.arguments[1].required, false);
    assert.equal(schema.arguments[1].default, 5);

    assert.ok(Object.isFrozen(schema));
    assert.ok(Object.isFrozen(schema.platforms));
    assert.ok(Object.isFrozen(schema.arguments));
    assert.ok(Object.isFrozen(schema.arguments[0]));

    original.platforms.pop();
    original.arguments[1].default = 99;

    assert.equal(schema.platforms.length, 2);
    assert.equal(schema.arguments[1].default, 5);
});

test("Definitions reject unknown fields, missing fields and invalid descriptions", () => {
    for (const key of Object.keys(definition())) {
        const incomplete = definition();
        delete incomplete[key];
        assert.throws(() => validateToolDefinition(incomplete), /Missing tool definition field/);
    }

    assert.throws(() => validateToolDefinition(null), /must be an object/);
    assert.throws(() => validateToolDefinition(definition({ unknown: true })), /Unknown tool definition field/);

    for (const description of ["", " ", null, 123, "x".repeat(1025), "a\0b"]) {
        assert.throws(() => validateToolDefinition(definition({ description })), /description/);
    }
});

test("Only the initial supported runtime, platforms and payload modes are accepted", () => {
    for (const runtime of ["bash", "pwsh", "", null]) {
        assert.throws(() => validateToolDefinition(definition({ runtime })), /runtime/);
    }

    for (const platforms of [[], ["darwin"], ["linux", "linux"], "linux", null]) {
        assert.throws(() => validateToolDefinition(definition({ platforms })), /platforms/);
    }

    for (const payload of ["script", "optional", true, null]) {
        assert.throws(() => validateToolDefinition(definition({ payload })), /payload/);
    }

    assert.deepEqual(validateToolDefinition(definition({ platforms: ["linux"] })).platforms, ["linux"]);
    assert.equal(validateToolDefinition(definition({ payload: "text" })).payload, "text");
});

test("Tool entrypoints are portable direct filenames rather than arbitrary paths", () => {
    for (const entrypoint of [
        "../index.js", "lib/index.js", "lib\\index.js", "/index.js",
        "C:\\index.js", "index.js:stream", "index.js ", "index.js.",
        "index.exe", "index", ".hidden.js", "CON.js", "LPT1.js",
        "a\0.js", `${"a".repeat(128)}.js`
    ]) {
        assert.throws(() => validateToolDefinition(definition({ entrypoint })), /entrypoint/);
    }

    for (const entrypoint of ["index.js", "main.cjs", "run-tool.js", "my.tool.js"]) {
        assert.equal(validateToolDefinition(definition({ entrypoint })).entrypoint, entrypoint);
    }
});

test("Argument schemas reject duplicate names, unsupported types and unsafe names", () => {
    for (const name of ["", "9name", "with space", "a.b", "__proto__", "constructor", "prototype"]) {
        assert.throws(() => validateToolDefinition(definition({
            arguments: [{ name, type: "string" }]
        })), /argument name/);
    }

    assert.throws(() => validateToolDefinition(definition({
        arguments: [{ name: "a", type: "string" }, { name: "a", type: "boolean" }]
    })), /Duplicate tool argument/);

    assert.throws(() => validateToolDefinition(definition({
        arguments: [{ name: "a", type: "object" }]
    })), /Unsupported argument type/);

    assert.throws(() => validateToolDefinition(definition({
        arguments: [{ name: "a", type: "string", unexpected: true }]
    })), /Unknown argument field/);
});

test("Argument requirements and defaults are checked against declared types", () => {
    for (const argument of [
        { name: "a", type: "string", required: true, default: "" },
        { name: "a", type: "string", required: "false" },
        { name: "a", type: "string", default: 5 },
        { name: "a", type: "integer", default: "5" },
        { name: "a", type: "integer", default: 1.5 },
        { name: "a", type: "integer", default: Number.MAX_SAFE_INTEGER + 1 },
        { name: "a", type: "boolean", default: "false" },
        { name: "a", type: "boolean", default: null }
    ]) {
        assert.throws(() => validateToolDefinition(definition({ arguments: [argument] })));
    }

    const schema = validateToolDefinition(definition({
        arguments: [
            { name: "text", type: "string", default: "" },
            { name: "count", type: "integer", default: 0 },
            { name: "enabled", type: "boolean", default: false }
        ]
    }));

    assert.deepEqual(schema.arguments.map(argument => argument.default), ["", 0, false]);
});

test("Tool schemas have a bounded number of arguments and support argument-free tools", () => {
    const args = Array.from({ length: MAX_ARGUMENTS + 1 }, (_, index) => ({
        name: `arg${index}`, type: "string"
    }));

    assert.throws(() => validateToolDefinition(definition({ arguments: args })), /at most/);

    assert.equal(validateToolDefinition(definition({
        arguments: args.slice(0, MAX_ARGUMENTS)
    })).arguments.length, MAX_ARGUMENTS);

    const normalized = normalizeToolInvocation(definition({ arguments: [] }), {});

    assert.deepEqual(normalized, { args: {}, payload: null });
});

test("Invocation normalization converts raw values and applies typed defaults", () => {
    const result = normalizeToolInvocation(definition(), {
        repository: "owner/repository",
        limit: "10",
        includePrereleases: "true"
    });

    assert.deepEqual(result, {
        args: {
            repository: "owner/repository",
            limit: 10,
            includePrereleases: true
        },
        payload: null
    });

    const defaults = normalizeToolInvocation(definition(), {
        repository: "owner/repository"
    });

    assert.deepEqual(defaults.args, {
        repository: "owner/repository",
        limit: 5,
        includePrereleases: false
    });

    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.args));
});

test("Invocation normalization rejects missing, unknown and malformed raw arguments", () => {
    assert.throws(() => normalizeToolInvocation(definition(), {}), /Missing required/);

    assert.throws(() => normalizeToolInvocation(definition(), {
        repository: "owner/repo", unknown: "value"
    }), /Unknown tool argument/);

    for (const limit of ["1.5", "1e2", "0x10", "+1", "01", "", " 5", "9007199254740992", 5]) {
        assert.throws(() => normalizeToolInvocation(definition(), {
            repository: "owner/repo", limit
        }), /Argument limit/);
    }

    for (const includePrereleases of ["TRUE", "False", "yes", "1", false]) {
        assert.throws(() => normalizeToolInvocation(definition(), {
            repository: "owner/repo", includePrereleases
        }), /Argument includePrereleases/);
    }

    const invalid = JSON.parse('{"repository":"owner/repo","__proto__":"invalid"}');

    assert.throws(() => normalizeToolInvocation(definition(), invalid), /Unknown tool argument/);
});

test("Optional arguments without defaults remain omitted and explicit empty strings remain present", () => {
    const schema = definition({
        arguments: [
            { name: "name", type: "string" },
            { name: "count", type: "integer" },
            { name: "flag", type: "boolean" }
        ]
    });

    assert.deepEqual(normalizeToolInvocation(schema, {}).args, {});

    assert.deepEqual(normalizeToolInvocation(schema, {
        name: "", count: "-5", flag: "false"
    }).args, { name: "", count: -5, flag: false });
});

test("Payload normalization requires the declared mode and preserves exact text", () => {
    const raw = { repository: "owner/repo" };
    const schema = definition({ payload: "text" });

    assert.throws(() => normalizeToolInvocation(schema, raw), /requires one fenced/);
    assert.throws(() => normalizeToolInvocation(definition(), raw, ""), /does not accept/);

    for (const payload of ["", "line1\r\nline2\n", "  preserve spaces  "]) {
        assert.equal(normalizeToolInvocation(schema, raw, payload).payload, payload);
    }
});

test("Tool definition inspection verifies the entrypoint without importing or executing it", async t => {
    const f = fixture(t);
    const entrypoint = path.join(f.directory, "index.js");

    fs.writeFileSync(entrypoint, 'throw new Error("This implementation must not execute during inspection.");');

    const entry = await f.entry();
    const schema = await inspectToolDefinition(entry);

    assert.equal(entry.status, "metadata-ready");
    assert.equal(schema.entrypoint, "index.js");
    assert.equal(schema.runtime, "node");
});

test("Missing, empty or non-regular entrypoints cannot pass tool definition inspection", async t => {
    const f = fixture(t);
    const entrypoint = path.join(f.directory, "index.js");
    const entry = await f.entry();

    await assert.rejects(inspectToolDefinition(entry), /missing/);

    fs.writeFileSync(entrypoint, "");

    await assert.rejects(inspectToolDefinition(entry), /empty/);

    fs.unlinkSync(entrypoint);
    fs.mkdirSync(entrypoint);

    await assert.rejects(inspectToolDefinition(entry), /regular file/);
});

test("Tool definition inspection rejects invalid schemas and non-ready catalog entries", async t => {
    const f = fixture(t);

    f.manifest(definition({ runtime: "unknown" }));

    const entry = await f.entry();

    assert.equal(entry.status, "metadata-ready");

    await assert.rejects(inspectToolDefinition(entry), /Unsupported tool runtime/);

    for (const status of ["invalid", "conflict", "reserved"]) {
        await assert.rejects(inspectToolDefinition({ ...entry, status }), /metadata-ready/);
    }
});