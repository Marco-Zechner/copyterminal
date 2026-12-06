const test = require("node:test");
const assert = require("node:assert/strict");

const { parse, parseHotfix } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");

const builtins = new Set(toolNames);
const fence = "`".repeat(3);
const opening = "@agent-" + "start";
const closing = "@agent-" + "end";

function definition(overrides = {}) {
    return {
        description: "Test dynamic parser integration.",
        runtime: "node",
        entrypoint: "index.cjs",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "name", type: "string", required: true },
            { name: "count", type: "integer", default: 3 },
            { name: "enabled", type: "boolean", default: false }
        ],
        payload: "none",
        ...overrides
    };
}

function definitions(overrides = {}) {
    return new Map([["example-tool", definition(overrides)]]);
}

function batch(body, eol = "\n") {
    return [opening, body, closing].join(eol);
}

function payload(text, eol = "\n", delimiter = fence) {
    return [delimiter, text, delimiter].join(eol);
}

function tool(parsed, name = "example-tool") {
    assert.equal(parsed.ok, true, parsed.error);

    const result = parsed.modules.find(module => module.type === name);

    assert.ok(result, `Missing parsed ${name} module.`);

    return result;
}

test("Dynamic invocation names are recognized only through explicitly supplied definitions", () => {
    const source = batch('~~:example-tool name="example"');

    const unavailable = parse(source, builtins);

    assert.equal(unavailable.ok, false);
    assert.match(unavailable.error, /Unknown Agent invocation/);

    const available = parse(source, builtins, definitions());

    const module = tool(available);

    assert.equal(module.dynamicTool, true);
    assert.deepEqual(module.args, { name: "example" });
    assert.equal(available.cleanedInput, source);
    assert.equal(builtins.has("example-tool"), false);
});

test("Dynamic arguments retain raw text rather than replacing it with normalized values or defaults", () => {
    const source = batch('~~:example-tool name="Grüße 世界" count=-5 enabled=false');

    const module = tool(parse(source, builtins, definitions()));

    assert.deepEqual(module.args, {
        name: "Grüße 世界", count: "-5", enabled: "false"
    });

    const omitted = tool(parse(batch('~~:example-tool name=""'), builtins, definitions()));

    assert.deepEqual(omitted.args, { name: "" });
    assert.equal(Object.hasOwn(omitted.args, "count"), false);
    assert.equal(Object.hasOwn(omitted.args, "enabled"), false);
});

test("Dynamic parser rejects missing, unknown and invalid arguments before execution", () => {
    const cases = [
        ["~~:example-tool", /Missing required/],
        ["~~:example-tool name=x unknown=y", /Unknown tool argument/],
        ["~~:example-tool name=x count=1.5", /decimal integer/],
        ["~~:example-tool name=x count=9007199254740992", /valid integer/],
        ["~~:example-tool name=x enabled=TRUE", /true or false/],
        ["~~:example-tool name=x __proto__=y", /Unknown tool argument/]
    ];

    for (const [invocation, expected] of cases) {
        const parsed = parse(batch(invocation), builtins, definitions());

        assert.equal(parsed.ok, false, invocation);
        assert.equal(parsed.code, "AGENT_DYNAMIC_ARGUMENT");
        assert.match(parsed.error, expected);
        assert.equal(parsed.line, 2);
    }
});

test("Duplicate arguments still use the existing parser diagnostic", () => {
    const parsed = parse(batch("~~:example-tool name=x name=y"), builtins, definitions());

    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Duplicate argument/);
});

test("Text payload definitions consume exactly one fence and preserve source offsets", () => {
    const content = "  first\r\nsecond\r\n世界  ";
    const invocation = '~~:example-tool name="example"';
    const body = invocation + "\r\n" + payload(content, "\r\n");
    const source = batch(body, "\r\n");

    const parsed = parse(source, builtins, definitions({ payload: "text" }));
    const module = tool(parsed);

    assert.equal(module.value, content);
    assert.equal(module.dynamicTool, true);
    assert.equal(source.slice(module.sourceStart, module.sourceEnd), body);
    assert.equal(parsed.cleanedInput, source);
});

test("An empty required text payload remains valid and distinct from a missing payload", () => {
    const schema = definitions({ payload: "text" });

    const present = parse(batch("~~:example-tool name=x\n" + payload("")), builtins, schema);

    assert.equal(tool(present).value, "");

    const missing = parse(batch("~~:example-tool name=x"), builtins, schema);

    assert.equal(missing.ok, false);
    assert.match(missing.error, /opening code fence/);
});

test("Longer payload fences can contain shorter literal fences and Agent invocations", () => {
    const delimiter = fence + "`";
    const content = [
        "Example",
        fence,
        "~~:echo must remain literal",
        fence
    ].join("\n");

    const source = batch("~~:example-tool name=x\n" + payload(content, "\n", delimiter));

    const parsed = parse(source, builtins, definitions({ payload: "text" }));

    assert.equal(tool(parsed).value, content);
    assert.equal(parsed.modules.some(module => module.type === "echo"), false);
});

test("Payload-free dynamic tools reject an adjacent unexpected fenced payload", () => {
    const source = batch("~~:example-tool name=x\n\n" + payload("unexpected"));
    const parsed = parse(source, builtins, definitions());

    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "AGENT_DYNAMIC_PAYLOAD");
    assert.match(parsed.error, /does not accept a fenced payload/);
});

test("Dynamic text tools reject an unexpected second payload", () => {
    const source = batch([
        "~~:example-tool name=x",
        payload("first"),
        "",
        payload("second")
    ].join("\n"));

    const parsed = parse(source, builtins, definitions({ payload: "text" }));

    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "AGENT_DYNAMIC_PAYLOAD");
    assert.match(parsed.error, /exactly one fenced payload/);
});

test("Dynamic tools coexist with built-in tools, sections and existing source boundaries", () => {
    const source = batch([
        '~~:section title="Inspection"',
        "~~:echo before",
        "~~:example-tool name=x",
        "~~:echo after"
    ].join("\n"));

    const parsed = parse(source, builtins, definitions());

    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.cleanedInput, source);

    assert.deepEqual(parsed.modules.map(module => module.type), [
        "text", "section", "echo", "example-tool", "echo", "text"
    ]);

    assert.equal(tool(parsed, "echo").value, "before");
    assert.equal(Object.hasOwn(tool(parsed, "echo"), "dynamicTool"), false);
});

test("Standalone fenced examples retain existing behavior when separated from a dynamic invocation by prose", () => {
    const source = batch([
        "~~:example-tool name=x",
        "Example documentation:",
        payload("~~:echo literal"),
        "~~:echo actual"
    ].join("\n"));

    const parsed = parse(source, builtins, definitions());

    assert.equal(parsed.ok, true, parsed.error);
    assert.ok(parsed.modules.some(module => module.type === "unknown"));
    assert.equal(parsed.modules.filter(module => module.type === "echo").length, 1);
    assert.equal(tool(parsed, "echo").value, "actual");
});

test("Dynamic definitions cannot override built-ins, directives or internal module types", () => {
    const source = batch("~~:echo test");

    for (const name of [
        "echo", "write", "verify-root", "switch-root", "section",
        "compression", "text", "unknown", "constructor", "prototype"
    ]) {
        assert.throws(() => parse(source, builtins, new Map([
            [name, definition()]
        ])), /Conflicting or reserved dynamic tool name/);
    }

    for (const name of ["", "UPPERCASE", "with spaces", "_name", "a--b"]) {
        assert.throws(() => parse(source, builtins, new Map([
            [name, definition()]
        ])), /Invalid dynamic tool invocation name/);
    }
});

test("Invalid supplied schemas cannot become recognized tool definitions", () => {
    const source = batch("~~:example-tool name=x");

    assert.throws(() => parse(source, builtins, {}), /must be supplied as a Map/);

    assert.throws(() => parse(source, builtins, definitions({
        runtime: "unsupported"
    })), /Unsupported tool runtime/);
});

test("Agent invalidation still prevents parsing a dynamic tool batch", () => {
    const source = batch([
        "~~:example-tool name=x",
        "@" + "~~:invalid"
    ].join("\n"));

    const parsed = parse(source, builtins, definitions());

    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "AGENT_INVALIDATED");
});

test("Dynamic definitions never register executable tools in Hotfix", () => {
    const source = [
        "@hotfix-" + "start",
        "~~:example-tool name=x",
        "@hotfix-" + "end"
    ].join("\n");

    const parsed = parseHotfix(source, definitions());

    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Unknown Agent invocation/);

    const ordinary = [
        "@hotfix-" + "start",
        "~~:echo ordinary",
        "@hotfix-" + "end"
    ].join("\n");

    assert.equal(parseHotfix(ordinary).ok, true);
});