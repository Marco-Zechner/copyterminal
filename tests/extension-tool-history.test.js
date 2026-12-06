const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const { parse } = require("../agent/parser");
const { diagnoseAgent } = require("../agent/diagnostics");
const { toolNames } = require("../agent/tools/registry");
const identity = require("../agent/execution-identity");
const navigation = require("../ui/history-navigation");
const { applyChanges } = require("../ui/agent-source");
const { definition, batch, prepareDynamicToolFixtures } = require("./helpers/dynamic-tool-fixtures");

const builtins = new Set(toolNames);
const fence = "`".repeat(3);

function clone(value) {
    // Match the existing History serialization contract.
    return JSON.parse(JSON.stringify(value));
}

function dynamicModule(modules) {
    const module = modules.find(item => item.dynamicTool === true);

    assert.ok(module, "Missing dynamic module.");

    return module;
}

function argument(module, name) {
    return module.dynamicDefinition.arguments.find(item => item.name === name);
}

function normalizeNewlines(value) {
    return value.replace(/\r\n|\r/g, "\n");
}

function makeEntry(source, modules) {
    const entry = {
        id: 1,
        mode: "agent",
        effectiveSource: source,
        input: clone(modules),
        inputSource: { prefix: "", raw: source, suffix: "" },
        rawOutput: "",
        processedOutput: "",
        sections: []
    };

    let section;

    for (const invocation of identity.enumerate(entry.input)) {
        if (invocation.kind === "section") {
            section = {
                id: invocation.id,
                kind: "section",
                moduleIndex: invocation.moduleIndex,
                inputRange: identity.getInputRange(invocation, source),
                children: [],
                status: "done"
            };

            entry.sections.push(section);
        } else if (invocation.kind === "tool") {
            section.children.push({
                id: invocation.id,
                kind: "tool",
                moduleIndex: invocation.moduleIndex,
                inputRange: identity.getInputRange(invocation, source),
                status: "done"
            });
        }
    }

    return entry;
}

test("Retained dynamic schemas remain independent of current registry definitions", () => {
    const fixtures = prepareDynamicToolFixtures();
    const entry = makeEntry(fixtures.source, fixtures.modules);
    const historical = dynamicModule(entry.input);
    const current = dynamicModule(fixtures.refreshedModules);

    assert.equal(argument(historical, "count").default, 3);
    assert.equal(argument(current, "count").default, 9);
    assert.equal(argument(historical, "extra"), undefined);
    assert.ok(argument(current, "extra"));

    assert.notEqual(historical.dynamicDefinition, current.dynamicDefinition);
    assert.equal(historical.value, current.value);

    // Reconstructing an unchanged editor from retained metadata must
    // preserve its original source, not insert present-day defaults.
    const restored = applyChanges(entry.inputSource, [{
        original: historical,
        updated: { ...historical, args: { ...historical.args } }
    }]);

    assert.deepEqual(restored, entry.inputSource);
    assert.deepEqual(historical.args, { message: "original message" });
});

test("Historical dynamic invocation navigation retains exact mixed-ending source ranges", () => {
    const fixtures = prepareDynamicToolFixtures();
    const entry = makeEntry(fixtures.source, fixtures.modules);
    const node = entry.sections.flatMap(section => section.children)
        .find(item => entry.input[item.moduleIndex].dynamicTool === true);

    assert.ok(node);

    const target = navigation.resolveNavigationInput(entry, node, entry.effectiveSource.length);

    assert.equal(target.moduleIndex, node.moduleIndex);
    assert.equal(target.fallback, false);

    const source = entry.effectiveSource;
    const start = source.indexOf("~~:example-tool");
    const bodyEnd = source.lastIndexOf("\n@agent-" + "end");

    assert.equal(target.range.start, start);

    // The parser may include the closing fence's physical separator
    // in the invocation range. Either way, no adjacent marker belongs
    // to the invocation itself.
    assert.ok(target.range.end === bodyEnd || target.range.end === bodyEnd + 1);

    const exactBody = source.slice(target.range.start, target.range.end);

    assert.ok(exactBody.includes("  first\r\nsecond\n世界  "));
    assert.ok(exactBody.startsWith('~~:example-tool message="original message"'));
    assert.equal(exactBody.includes("@agent-" + "end"), false);

    const projected = navigation.projectInputRange(
        entry.inputSource, source, target.range
    );

    assert.deepEqual(projected, [{
        key: "raw",
        start: normalizeNewlines(source.slice(0, target.range.start)).length,
        end: normalizeNewlines(source.slice(0, target.range.end)).length
    }]);

    assert.equal(navigation.validateSnapshot(entry, {
        busy: false,
        historyId: entry.id,
        mode: entry.mode,
        source,
        rawOutput: entry.rawOutput,
        processedOutput: entry.processedOutput
    }), null);
});

test("Repeated dynamic invocations retain separate History identities and output owners", () => {
    const source = batch([
        '~~:section title="Historical calls"',
        "~~:example-tool message=first",
        fence,
        "first payload",
        fence,
        "~~:example-tool message=second",
        fence,
        "second payload",
        fence
    ].join("\n"));

    const parsed = parse(source, builtins, new Map([
        ["example-tool", definition()]
    ]));

    assert.equal(parsed.ok, true, parsed.error);

    const entry = makeEntry(source, parsed.modules);
    const [first, second] = entry.sections[0].children;

    assert.equal(first.id, "agent-tool-1");
    assert.equal(second.id, "agent-tool-2");
    assert.notEqual(first.moduleIndex, second.moduleIndex);
    assert.ok(first.inputRange.end <= second.inputRange.start);

    assert.equal(entry.input[first.moduleIndex].args.message, "first");
    assert.equal(entry.input[second.moduleIndex].args.message, "second");

    entry.rawOutput = "FIRST\nSECOND\n";
    entry.processedOutput = "F\nS\n";

    first.rawOutputRanges = [{ start: 0, end: 6 }];
    second.rawOutputRanges = [{ start: 6, end: 13 }];

    first.processedOutputRanges = [{ start: 0, end: 2 }];
    second.processedOutputRanges = [{ start: 2, end: 4 }];

    for (const [node, raw, processed] of [
        [first, "FIRST\n", "F\n"],
        [second, "SECOND\n", "S\n"]
    ]) {
        for (const [view, expected] of [["raw", raw], ["processed", processed]]) {
            const output = entry[`${view}Output`];

            const target = navigation.resolveOutputTarget(
                entry.sections, node.id, view, output.length
            );

            assert.equal(target.kind, "exact");
            assert.equal(target.ranges.map(range =>
                output.slice(range.start, range.end)).join(""), expected);
        }
    }
});

test("Restoring a retained dynamic definition does not register it for execution", () => {
    const fixtures = prepareDynamicToolFixtures();
    const entry = makeEntry(fixtures.source, fixtures.modules);
    const historical = dynamicModule(entry.input);

    assert.equal(historical.dynamicTool, true);
    assert.equal(historical.dynamicDefinition.payload, "text");

    assert.equal(agent.parse(entry.effectiveSource).ok, false);
    assert.ok(agent.diagnose(entry.effectiveSource).diagnostics.length > 0);

    const result = agent.run({
        input: entry.effectiveSource,
        onOutput() {
            assert.fail("Unavailable historical tool started producing output.");
        },
        onExit() {
            assert.fail("Unavailable historical tool started an execution.");
        }
    });

    assert.equal(result.ok, false);
    assert.equal(agent.getExecutionSnapshot(), null);

    // Rejected execution must not modify the historical snapshot.
    assert.equal(dynamicModule(entry.input).dynamicDefinition.payload, "text");
    assert.equal(entry.effectiveSource, fixtures.source);
});

test("Historical metadata cannot bypass incompatible current argument requirements", () => {
    const fixtures = prepareDynamicToolFixtures();
    const entry = makeEntry(fixtures.source, fixtures.modules);
    const historical = dynamicModule(entry.input);

    const schema = definition();

    schema.arguments.push({
        name: "extra",
        type: "string",
        required: true
    });

    const currentDefinitions = new Map([["example-tool", schema]]);
    const parsed = parse(entry.effectiveSource, builtins, currentDefinitions);

    assert.equal(parsed.ok, false);

    const diagnostics = diagnoseAgent(entry.effectiveSource, {
        definitions: currentDefinitions
    });

    assert.ok(diagnostics.diagnostics.some(item =>
        item.code === "AGENT_DYNAMIC_ARGUMENT" && item.message.includes("extra")));

    assert.equal(argument(historical, "extra"), undefined);
    assert.equal(argument(historical, "count").default, 3);

    const updatedArgs = { ...historical.args, extra: "explicit value" };

    const updated = applyChanges(entry.inputSource, [{
        original: historical,
        updated: { ...historical, args: updatedArgs }
    }]);

    const reparsed = parse(updated.raw, builtins, currentDefinitions);

    assert.equal(reparsed.ok, true, reparsed.error);
    assert.equal(dynamicModule(reparsed.modules).args.extra, "explicit value");

    // Inspecting or preparing a revised invocation must never mutate
    // the historical execution's original source or argument snapshot.
    assert.equal(entry.effectiveSource, fixtures.source);
    assert.equal(Object.hasOwn(historical.args, "extra"), false);
});