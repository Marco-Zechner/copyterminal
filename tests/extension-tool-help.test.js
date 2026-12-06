const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { buildExtensionCatalog } = require("../extensions/catalog");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { createToolHelpSnapshot, MAX_TOOL_HELP_BYTES } = require("../extensions/tool-help");
const { toolNames, topicNames } = require("../agent/tools/registry");

const help = require("../agent/tools/help");

function definition(overrides = {}) {
    return {
        description: "Test dynamic documentation.",
        runtime: "node",
        entrypoint: "index.cjs",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "message", type: "string", required: true },
            { name: "count", type: "integer", default: 3 },
            { name: "enabled", type: "boolean", default: false }
        ],
        payload: "text",
        ...overrides
    };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-help-"));
    const root = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function tool(id, content = "# Tool documentation", schema = definition(), relativePath = id) {
        const directory = path.join(root, relativePath);

        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: schema
        }));

        fs.writeFileSync(path.join(directory, "help.md"), content);

        fs.writeFileSync(path.join(directory, "index.cjs"),
            'throw new Error("Documentation must never load extension implementation code.");');

        return directory;
    }

    async function snapshot(options = {}) {
        const catalog = await buildExtensionCatalog("tools", root);

        return buildToolRegistrySnapshot(catalog, options);
    }

    return { root, tool, snapshot };
}

test("Dynamic Help includes only explicitly selected ready tool candidates", async t => {
    const f = fixture(t);

    f.tool("selected-tool", "# Selected documentation\n\nExample usage.");
    f.tool("unselected-tool", "# Unselected documentation");

    const snapshot = await f.snapshot();

    const documentation = await createToolHelpSnapshot(snapshot, {
        toolIds: ["selected-tool"]
    });

    assert.deepEqual([...documentation.keys()], ["selected-tool"]);

    const service = help.create({ dynamicDocumentation: documentation });
    const listing = service.run();

    assert.equal(listing.ok, true);
    assert.ok(listing.output.includes(`Available tools: ${toolNames.join(", ")}, selected-tool`));
    assert.ok(listing.output.includes(`Documentation-only topics: ${topicNames.join(", ")}`));
    assert.equal(listing.output.includes("unselected-tool"), false);

    const selected = service.run({ tool: "selected-tool" });

    assert.equal(selected.ok, true);
    assert.match(selected.output, /## Validated invocation definition/);
    assert.match(selected.output, /## Tool-provided documentation/);
    assert.match(selected.output, /# Selected documentation/);
    assert.match(selected.output, /Example usage/);

    const schema = JSON.parse(selected.output.split("```json\n")[1].split("\n```")[0]);

    assert.deepEqual(schema, definition({
        arguments: [
            { name: "message", type: "string", required: true },
            { name: "count", type: "integer", required: false, default: 3 },
            { name: "enabled", type: "boolean", required: false, default: false }
        ]
    }));

    assert.equal(service.run({ tool: "unselected-tool" }).ok, false);
    assert.equal(help.run({ tool: "selected-tool" }).ok, false);
});

test("An empty selection does not read discovered tool documentation", async t => {
    const f = fixture(t);
    const directory = f.tool("example-tool");
    const snapshot = await f.snapshot();

    fs.unlinkSync(path.join(directory, "help.md"));

    const documentation = await createToolHelpSnapshot(snapshot, { toolIds: [] });

    assert.equal(documentation.size, 0);
    assert.deepEqual(
        withoutHelpTimestamp(help.create({ dynamicDocumentation: documentation }).run()),
        withoutHelpTimestamp(help.run())
    );
});

function withoutHelpTimestamp(result) {
    const timestamp = /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}\.\d{3}(?= ~~:help\b)/;
    assert.match(result.output, timestamp);
    return { ...result, output: result.output.replace(timestamp, "0000.00.00 00:00:00.000") };
}

test("Dynamic documentation selection rejects unknown, duplicate and reserved IDs", async t => {
    const f = fixture(t);

    f.tool("example-tool");

    const snapshot = await f.snapshot();

    for (const [toolIds, expected] of [
        [undefined, /explicit array/],
        [["missing-tool"], /exactly one tool candidate/],
        [["example-tool", "example-tool"], /Duplicate/],
        [["read"], /reserved/],
        [["section"], /reserved/],
        [["constructor"], /reserved/],
        [["../example-tool"], /Invalid or reserved/]
    ]) {
        await assert.rejects(createToolHelpSnapshot(snapshot, { toolIds }), expected);
    }
});

test("Conflicting and platform-unavailable candidates are not documentation-ready", async t => {
    const f = fixture(t);

    f.tool("conflicting-tool", "First document", definition(), "first");
    f.tool("conflicting-tool", "Second document", definition(), "second");

    const otherPlatform = process.platform === "win32" ? "linux" : "win32";

    f.tool("other-platform", "# Other platform", definition({
        platforms: [otherPlatform]
    }));

    const snapshot = await f.snapshot();

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["conflicting-tool"]
    }), /exactly one tool candidate/);

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["other-platform"]
    }), /not definition-ready/);
});

test("Incomplete or wrong-platform snapshots cannot supply selected tool documentation", async t => {
    const f = fixture(t);

    f.tool("example-tool");

    const snapshot = await f.snapshot();

    await assert.rejects(createToolHelpSnapshot({
        ...snapshot, complete: false
    }, {
        toolIds: ["example-tool"]
    }), /incomplete/);

    await assert.rejects(createToolHelpSnapshot({
        ...snapshot,
        platform: process.platform === "win32" ? "linux" : "win32"
    }, {
        toolIds: ["example-tool"]
    }), /current platform/);

    assert.equal((await createToolHelpSnapshot({
        ...snapshot, complete: false
    }, {
        toolIds: []
    })).size, 0);
});

test("Documentation reads reject missing and replaced non-regular Help files", async t => {
    const f = fixture(t);
    const directory = f.tool("example-tool");
    const snapshot = await f.snapshot();
    const filename = path.join(directory, "help.md");

    fs.unlinkSync(filename);

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["example-tool"]
    }), /missing/i);

    fs.mkdirSync(filename);

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["example-tool"]
    }), /regular file/i);
});

test("Dynamic documentation rejects oversized, invalid UTF-8 and empty text", async t => {
    const f = fixture(t);
    const directory = f.tool("example-tool");
    const snapshot = await f.snapshot();
    const filename = path.join(directory, "help.md");

    const cases = [
        [Buffer.alloc(MAX_TOOL_HELP_BYTES + 1, 65), /byte limit/],
        [Buffer.from([0xc3, 0x28]), /valid UTF-8/],
        [" \r\n\t ", /nonempty text/],
        ["example\0document", /nonempty text/]
    ];

    for (const [content, expected] of cases) {
        fs.writeFileSync(filename, content);

        await assert.rejects(createToolHelpSnapshot(snapshot, {
            toolIds: ["example-tool"]
        }), expected);
    }
});

test("A Help service retains its documentation snapshot until explicitly recreated", async t => {
    const f = fixture(t);
    const directory = f.tool("example-tool", "# Original documentation");

    const documentation = await createToolHelpSnapshot(await f.snapshot(), {
        toolIds: ["example-tool"]
    });

    const service = help.create({ dynamicDocumentation: documentation });

    fs.writeFileSync(path.join(directory, "help.md"), "# Updated documentation");

    documentation.set("example-tool", "# Caller mutated its Map");
    documentation.set("added-tool", "# Caller added another entry");

    assert.match(service.run({ tool: "example-tool" }).output, /Original documentation/);
    assert.equal(service.run({ tool: "added-tool" }).ok, false);

    const refreshed = help.create({
        dynamicDocumentation: await createToolHelpSnapshot(await f.snapshot(), {
            toolIds: ["example-tool"]
        })
    });

    assert.match(refreshed.run({ tool: "example-tool" }).output, /Updated documentation/);
});

test("Dynamic documentation respects cancellation and execution checkpoints", async t => {
    const f = fixture(t);

    f.tool("example-tool");

    const snapshot = await f.snapshot();
    const controller = new AbortController();

    controller.abort(new Error("Documentation cancelled."));

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["example-tool"],
        signal: controller.signal
    }), /Documentation cancelled/);

    let checkpoints = 0;

    await assert.rejects(createToolHelpSnapshot(snapshot, {
        toolIds: ["example-tool"],
        checkpoint() {
            if (++checkpoints === 3) throw new Error("Documentation checkpoint stopped.");
        }
    }), /Documentation checkpoint stopped/);
});

test("Help factory rejects reserved names and preserves built-in behavior", () => {
    for (const name of ["read", "compression", "constructor", "../read"]) {
        assert.throws(() => help.create({
            dynamicDocumentation: new Map([[name, "Replacement"]])
        }), /reserved/);
    }

    assert.throws(() => help.create({
        dynamicDocumentation: new Map([["example-tool", ""]])
    }), /Missing dynamic documentation/);

    assert.throws(() => help.create({
        dynamicDocumentation: {}
    }), /Map/);

    const service = help.create({
        dynamicDocumentation: new Map([["example-tool", "Example documentation"]])
    });

    for (const name of ["read", "section", "compression"]) {
        assert.deepEqual(
            withoutHelpTimestamp(service.run({ tool: name })),
            withoutHelpTimestamp(help.run({ tool: name }))
        );
    }

    for (const name of ["../read", "__proto__", "prototype", "toString"]) {
        assert.equal(service.run({ tool: name }).ok, false);
    }

    assert.equal(service.run({ tool: "example-tool", path: "../other" }).ok, false);
});