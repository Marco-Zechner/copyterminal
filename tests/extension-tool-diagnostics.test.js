const test = require("node:test");
const assert = require("node:assert/strict");

const { parse, parseHotfix } = require("../agent/parser");
const { diagnoseAgent } = require("../agent/diagnostics");
const { toolNames } = require("../agent/tools/registry");
const { definition, batch } = require("./helpers/dynamic-tool-fixtures");

const builtins = new Set(toolNames);

function definitions() {
    return new Map([["example-tool", definition({ payload: "none" })]]);
}

test("Explicitly selected dynamic definitions participate in live Agent diagnostics", () => {
    const source = batch("~~:example-tool message=example");
    const result = diagnoseAgent(source, { definitions: definitions() });

    assert.equal(result.ok, true);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.omitted, 0);
});

test("Dynamic diagnostics report invalid arguments at the invocation source range", () => {
    const source = batch("~~:example-tool message=example count=1.5");
    const result = diagnoseAgent(source, { definitions: definitions() });

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);

    const diagnostic = result.diagnostics[0];

    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.code, "AGENT_DYNAMIC_ARGUMENT");
    assert.match(diagnostic.message, /decimal integer/);
    assert.equal(source.slice(diagnostic.start, diagnostic.end),
        "~~:example-tool message=example count=1.5");
});

test("Default diagnostics never recognize an unselected dynamic tool", () => {
    const source = batch("~~:example-tool message=example");

    const selected = diagnoseAgent(source, { definitions: definitions() });
    const removed = diagnoseAgent(source);

    assert.deepEqual(selected.diagnostics, []);
    assert.equal(removed.diagnostics.length, 1);
    assert.equal(removed.diagnostics[0].severity, "error");
    assert.match(removed.diagnostics[0].message, /Unknown Agent invocation/);
});

test("Help modules carry only explicitly selected dynamic documentation names", () => {
    const selected = definitions();

    selected.set("another-tool", definition({ payload: "none" }));

    const source = batch("~~:help");
    const parsed = parse(source, builtins, selected);

    assert.equal(parsed.ok, true, parsed.error);

    const module = parsed.modules.find(item => item.type === "help");

    assert.deepEqual(module.dynamicHelpNames, ["another-tool", "example-tool"]);
    assert.deepEqual(module.args, {});

    selected.clear();

    assert.deepEqual(module.dynamicHelpNames, ["another-tool", "example-tool"]);

    const refreshed = parse(source, builtins, selected);
    const refreshedHelp = refreshed.modules.find(item => item.type === "help");

    assert.equal(Object.hasOwn(refreshedHelp, "dynamicHelpNames"), false);
});

test("Dynamic Help selection metadata does not leak into unrelated tools or Hotfix", () => {
    const parsed = parse(batch("~~:echo message"), builtins, definitions());

    assert.equal(parsed.ok, true);

    const echo = parsed.modules.find(item => item.type === "echo");

    assert.equal(Object.hasOwn(echo, "dynamicHelpNames"), false);

    const hotfix = parseHotfix([
        "@hotfix-" + "start", "~~:help", "@hotfix-" + "end"
    ].join("\n"));

    assert.equal(hotfix.ok, true, hotfix.error);

    const help = hotfix.modules.find(item => item.type === "help");

    assert.equal(Object.hasOwn(help, "dynamicHelpNames"), false);
});