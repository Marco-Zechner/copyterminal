const test = require("node:test");
const assert = require("node:assert/strict");

const { tokenizeAgent, tokenizeHeader } = require("../ui/agent-highlight");
const { parse } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");
const { definition, batch } = require("./helpers/dynamic-tool-fixtures");

const builtins = new Set(toolNames);
const fence = "`".repeat(3);
const longFence = "`".repeat(4);

function flatten(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(flatten).join("");
    return flatten(value.content);
}

function collect(value, type) {
    if (typeof value === "string") return [];
    if (Array.isArray(value)) return value.flatMap(item => collect(item, type));

    return [
        ...(value.type === type ? [flatten(value.content)] : []),
        ...collect(value.content, type)
    ];
}

function highlight(source, mode = "agent") {
    const tokens = tokenizeAgent(source, undefined, mode);

    assert.equal(flatten(tokens), source);

    return tokens;
}

test("Dynamic invocation headers use the existing generic argument highlighting", () => {
    const header = '  ~~:example-tool message="Grüße 世界" note="" count=-0 enabled=false';
    const result = tokenizeHeader(header);

    assert.equal(result.type, "example-tool");
    assert.equal(flatten(result.tokens), header);
    assert.deepEqual({ ...result.args }, {
        message: "Grüße 世界", note: "", count: "-0", enabled: "false"
    });

    assert.deepEqual(collect(result.tokens, "agent-tool"), ["~~:example-tool"]);
});

test("Dynamic no-payload invocations coexist with built-in tools and sections", () => {
    const source = batch([
        '~~:section title="Dynamic example"',
        "~~:example-tool message=x",
        "~~:echo after"
    ].join("\n"));

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:example-tool", "~~:echo"]);
    assert.deepEqual(collect(tokens, "agent-directive"), ["~~:section"]);
    assert.equal(collect(tokens, "agent-fence").length, 0);

    const definitions = new Map([["example-tool", definition({ payload: "none" })]]);

    assert.equal(parse(source, builtins, definitions).ok, true);
});

test("Dynamic text payloads protect literal fences and Agent invocations", () => {
    const source = batch([
        "~~:example-tool message=x",
        longFence + "text",
        "~~:echo literal",
        fence,
        "@agent-" + "end",
        "世界",
        longFence,
        "~~:echo after"
    ].join("\r\n"));

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:example-tool", "~~:echo"]);
    assert.equal(collect(tokens, "agent-fence").length, 2);
    assert.equal(collect(tokens, "agent-boundary").length, 2);

    const parsed = parse(source, builtins, new Map([["example-tool", definition()]]));

    assert.equal(parsed.ok, true, parsed.error);

    const dynamic = parsed.modules.find(module => module.dynamicTool === true);

    assert.equal(dynamic.value, [
        "~~:echo literal", fence, "@agent-" + "end", "世界"
    ].join("\r\n"));
});

test("Incomplete dynamic payloads remain highlightable without treating content as tools", () => {
    const source = [
        "@agent-" + "start",
        "~~:example-tool message=x",
        fence + "text",
        "unfinished payload",
        "~~:echo literal"
    ].join("\n");

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:example-tool"]);
    assert.equal(collect(tokens, "agent-fence").length, 1);
});

test("Escaped dynamic invocation transport preserves exact physical source", () => {
    const source = [
        "@agent-" + "start",
        '~~:example-tool message="example value"',
        fence,
        "first",
        "second",
        fence,
        "~~:echo after",
        "@agent-" + "end"
    ].map(line => line + "\\").join("\r\n");

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:example-tool", "~~:echo"]);
    assert.equal(collect(tokens, "agent-fence").length, 2);
    assert.ok(collect(tokens, "agent-transport").length > 0);

    const parsed = parse(source, builtins, new Map([["example-tool", definition()]]));

    assert.equal(parsed.ok, true, parsed.error);

    const dynamic = parsed.modules.find(module => module.dynamicTool === true);

    assert.equal(dynamic.value, "first\r\nsecond");
});

test("Highlighting a dynamic invocation does not establish parser availability", () => {
    const source = batch("~~:example-tool message=x");

    assert.deepEqual(collect(highlight(source), "agent-tool"), ["~~:example-tool"]);
    assert.equal(parse(source, builtins).ok, false);

    const definitions = new Map([["example-tool", definition({ payload: "none" })]]);

    assert.equal(parse(source, builtins, definitions).ok, true);
});