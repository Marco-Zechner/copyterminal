const test = require("node:test");
const assert = require("node:assert/strict");

const { parse, parseHotfix } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");
const { validateToolDefinition, normalizeToolInvocation } = require("../extensions/tool-definition");
const { applyChanges } = require("../ui/agent-source");

const builtins = new Set(toolNames);
const fence = "`".repeat(3);

function definition(overrides = {}) {
    return {
        description: "Dynamic editor test.",
        runtime: "node",
        entrypoint: "index.cjs",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "message", type: "string", required: true },
            { name: "note", type: "string" },
            { name: "count", type: "integer", default: 3 },
            { name: "enabled", type: "boolean", default: false }
        ],
        payload: "none",
        ...overrides
    };
}

function fixture(body, schema = definition(), eol = "\n") {
    const source = ["@agent-" + "start", body, "@agent-" + "end"].join(eol);
    const definitions = new Map([["example-tool", schema]]);
    const parts = { prefix: "", raw: source, suffix: "" };

    function parseSource(value) {
        const parsed = parse(value, builtins, definitions);

        assert.equal(parsed.ok, true, parsed.error);

        const module = parsed.modules.find(item => item.type === "example-tool");

        assert.ok(module, "Missing dynamic module.");

        return module;
    }

    const original = parseSource(source);

    function edit(changes) {
        const updated = { ...original, ...changes };
        const result = applyChanges(parts, [{ original, updated }]);

        assert.equal(result.prefix, "");
        assert.equal(result.suffix, "");

        return { source: result.raw, module: parseSource(result.raw) };
    }

    return { source, original, edit, schema, definitions };
}

test("Dynamic modules carry validated declarative definitions for rendering", () => {
    const schema = definition();
    const f = fixture('~~:example-tool message=""', schema);

    assert.equal(f.original.dynamicTool, true);
    assert.equal(f.original.payloadMode, "none");
    assert.deepEqual(f.original.dynamicDefinition, validateToolDefinition(schema));
    assert.deepEqual(f.original.args, { message: "" });
    assert.ok(Object.isFrozen(f.original.dynamicDefinition));

    schema.arguments[2].default = 999;
    schema.description = "Changed source definition";

    assert.equal(f.original.dynamicDefinition.arguments[2].default, 3);
    assert.equal(f.original.dynamicDefinition.description, "Dynamic editor test.");
});

test("Built-in and Hotfix parsing do not acquire dynamic tool definitions", () => {
    const source = ["@agent-" + "start", "~~:echo message", "@agent-" + "end"].join("\n");
    const result = parse(source, builtins, new Map([["example-tool", definition()]]));

    assert.equal(result.ok, true, result.error);

    const echo = result.modules.find(module => module.type === "echo");

    assert.equal(Object.hasOwn(echo, "dynamicDefinition"), false);

    const hotfix = parseHotfix([
        "@hotfix-" + "start", "~~:example-tool message=x", "@hotfix-" + "end"
    ].join("\n"));

    assert.equal(hotfix.ok, false);
});

test("Unchanged dynamic arguments preserve original source formatting and omitted defaults", () => {
    const f = fixture('  ~~:example-tool   message=""');

    const result = f.edit({ args: { ...f.original.args } });

    assert.equal(result.source, f.source);
    assert.deepEqual(result.module.args, { message: "" });
});

test("Adding optional values preserves explicit empty strings and false booleans", () => {
    const f = fixture("~~:example-tool message=example");

    const args = { message: "example", note: "", count: "-0", enabled: "false" };
    const result = f.edit({ args });

    assert.deepEqual(result.module.args, args);
    assert.ok(result.source.includes('note=""'));
    assert.ok(result.source.includes("count=-0"));
    assert.ok(result.source.includes("enabled=false"));
});

test("Removing optional values restores omission without inserting defaults", () => {
    const f = fixture('~~:example-tool message=x note="" count=5 enabled=false');

    const result = f.edit({ args: { message: "x" } });

    assert.deepEqual(result.module.args, { message: "x" });
    assert.equal(result.source.includes("count="), false);
    assert.equal(result.source.includes("enabled="), false);
    assert.equal(result.source.includes("note="), false);

    const normalized = normalizeToolInvocation(f.schema, result.module.args, undefined);

    assert.deepEqual(normalized.args, { message: "x", count: 3, enabled: false });
});

test("Editing arguments alone preserves the exact original fenced text payload", () => {
    const content = "  first\r\nsecond\n世界  \r\n";
    const body = ['~~:example-tool message=x', fence + "text", content, fence].join("\r\n");
    const f = fixture(body, definition({ payload: "text" }), "\r\n");

    const result = f.edit({ args: { message: "new value", enabled: "true" } });

    assert.equal(result.module.value, content);
    assert.ok(result.source.includes(fence + "text\r\n" + content + "\r\n" + fence));
    assert.deepEqual(result.module.args, { message: "new value", enabled: "true" });
});

test("Editing dynamic payloads supports embedded fences and preserves literal line endings", () => {
    const f = fixture(["~~:example-tool message=x", fence, "old", fence].join("\n"),
        definition({ payload: "text" }));

    const content = ["  first", fence, "literal", fence.repeat(2), "last\r"].join("\n");

    const result = f.edit({ value: content });

    assert.equal(result.module.value, content);
    assert.deepEqual(result.module.args, { message: "x" });
    assert.ok(result.source.includes("`".repeat(7)));
});

test("Dynamic text payloads can be explicitly empty", () => {
    const f = fixture(["~~:example-tool message=x", fence, "old", fence].join("\n"),
        definition({ payload: "text" }));

    const result = f.edit({ value: "" });

    assert.equal(result.module.value, "");
    assert.equal(result.module.payloadMode, "text");
});

test("Invalid edited dynamic arguments remain subject to authoritative parser validation", () => {
    const f = fixture("~~:example-tool message=x");

    assert.throws(() => f.edit({
        args: { message: "x", count: "1.5" }
    }), /decimal integer/);

    assert.throws(() => f.edit({
        args: { message: "x", enabled: "invalid" }
    }), /true or false/);

    assert.throws(() => f.edit({
        args: { message: "first\nsecond" }
    }), /arguments must stay on one line/);
});