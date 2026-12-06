const assert = require("node:assert/strict");

const { parse } = require("../../agent/parser");
const { toolNames } = require("../../agent/tools/registry");

const builtins = new Set(toolNames);
const fence = "`".repeat(3);

function definition(overrides = {}) {
    return {
        description: "Dynamic renderer fixture. No implementation is loaded.",
        runtime: "node",
        entrypoint: "index.cjs",
        platforms: ["win32", "linux"],
        arguments: [
            { name: "message", type: "string", required: true },
            { name: "note", type: "string" },
            { name: "count", type: "integer", default: 3 },
            { name: "enabled", type: "boolean", default: false }
        ],
        payload: "text",
        ...overrides
    };
}

function batch(body) {
    return ["@agent-" + "start", body, "@agent-" + "end"].join("\n");
}

function parseWithDefinitions(source, definitions) {
    const parsed = parse(source, builtins, definitions);

    assert.equal(parsed.ok, true, parsed.error);

    return parsed.modules;
}

function prepareDynamicToolFixtures() {
    const schema = definition();
    const definitions = new Map([["example-tool", schema]]);
    const content = "  first\r\nsecond\n世界  ";
    const source = batch([
        '~~:example-tool message="original message"',
        fence + "text",
        content,
        fence
    ].join("\n"));

    const refreshedSchema = definition({
        arguments: [
            ...schema.arguments.map(argument => argument.name === "count"
                ? { ...argument, default: 9 } : argument),
            { name: "extra", type: "string" }
        ]
    });

    const refreshedDefinitions = new Map([["example-tool", refreshedSchema]]);
    const noPayloadDefinitions = new Map([[
        "example-tool", definition({ payload: "none" })
    ]]);

    const helpSource = batch("~~:help");
    const selectedHelpSource = batch('~~:help tool="example-tool"');

    return {
        source,
        modules: parseWithDefinitions(source, definitions),
        lfSource: source.replace(/\r\n/g, "\n"),
        lfModules: parseWithDefinitions(source.replace(/\r\n/g, "\n"), definitions),
        refreshedModules: parseWithDefinitions(source, refreshedDefinitions),
        noPayloadModules: parseWithDefinitions(
            batch("~~:example-tool message=example"), noPayloadDefinitions
        ),
        helpSource,
        helpModules: parseWithDefinitions(helpSource, definitions),
        removedHelpModules: parseWithDefinitions(helpSource, new Map()),
        selectedHelpSource,
        selectedHelpModules: parseWithDefinitions(selectedHelpSource, definitions),
        unavailableHelpModules: parseWithDefinitions(selectedHelpSource, new Map())
    };
}

function verifyDynamicToolEdits(fixtures, returnedEdits) {
    assert.equal(returnedEdits.length, 2);

    const definitions = new Map([["example-tool", definition()]]);
    const original = fixtures.modules.find(module => module.dynamicTool === true);

    assert.deepEqual(returnedEdits.map(edit => edit.presentation), ["tools", "grid"]);

    for (const edit of returnedEdits) {
        const modules = parseWithDefinitions(edit.source, definitions);
        const module = modules.find(item => item.dynamicTool === true);

        assert.ok(module, "Missing dynamic module after renderer serialization.");

        assert.deepEqual(module.args, {
            message: "new message",
            note: "",
            count: "-0",
            enabled: "false"
        });

        assert.equal(module.value, original.value);
        assert.ok(edit.source.includes('note=""'));
        assert.ok(edit.source.includes("count=-0"));
        assert.ok(edit.source.includes("enabled=false"));
    }

    assert.equal(returnedEdits[0].source, returnedEdits[1].source);
}

function verifyDynamicAdditionalEdits(payloadSource, helpSource, expectedPayload) {
    const definitions = new Map([["example-tool", definition()]]);
    const payloadModules = parseWithDefinitions(payloadSource, definitions);
    const payloadModule = payloadModules.find(module => module.dynamicTool === true);

    assert.ok(payloadModule);
    assert.equal(payloadModule.value, expectedPayload);
    assert.deepEqual(payloadModule.args, { message: "original message" });

    const helpModules = parseWithDefinitions(helpSource, definitions);
    const helpModule = helpModules.find(module => module.type === "help");

    assert.ok(helpModule);
    assert.deepEqual(helpModule.args, { tool: "example-tool" });
}

module.exports = {
    definition, batch, prepareDynamicToolFixtures,
    verifyDynamicToolEdits, verifyDynamicAdditionalEdits
};