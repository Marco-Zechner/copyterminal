const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const agent = require("../agent");
const { parseHotfix } = require("../agent/parser");
const { toolNames, documentation } = require("../agent/tools/registry");
const { isReservedToolId } = require("../extensions/tool-names");
const { createExtensionConfig } = require("../extensions/config");
const { diagnoseAgent } = require("../agent/diagnostics");

function batch(body) {
    return ["@agent-" + "start", body, "@agent-" + "end"].join("\n");
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-management-integration-"));
    const directory = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(directory, "settings"));
    const root = config.load().roots.tools;
    const cwd = path.join(directory, "project");

    fs.mkdirSync(cwd);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function createRoot() {
        fs.mkdirSync(root, { recursive: true });
    }

    return { directory, config, root, cwd, createRoot };
}

function execute(f, body, { configured = true } = {}) {
    return new Promise((resolve, reject) => {
        const frames = [];

        try {
            const started = agent.run({
                input: batch(body),
                cwd: f.cwd,
                extensionConfig: configured ? f.config : undefined,
                onOutput(value, metadata) {
                    frames.push({ text: String(value ?? ""), metadata });
                },
                onExit(exit) {
                    const human = frames.filter(frame =>
                        !frame.metadata?.event && frame.metadata?.stream !== "diagnostic");

                    resolve({
                        exit,
                        frames,
                        raw: human.map(frame => frame.text).join(""),
                        processed: human.map(frame => frame.metadata?.processedText ?? frame.text).join("")
                    });
                }
            });

            if (!started.ok) {
                reject(new Error(started.error || "Agent refused management execution."));
            }
        } catch (error) {
            reject(error);
        }
    });
}

test("Management is registered as a built-in tool with authoritative Help", () => {
    assert.ok(toolNames.includes("extensions"));
    assert.equal(documentation.extensions, "extensions/help.md");
    assert.equal(isReservedToolId("extensions"), true);

    const hotfix = parseHotfix([
        "@hotfix-" + "start",
        "~~:extensions",
        "@hotfix-" + "end"
    ].join("\n"));

    assert.equal(hotfix.ok, false);
});

test("Management parsing recognizes valid actions and preserves original arguments", () => {
    const root = path.resolve("Example Tools");

    const cases = [
        ["~~:extensions", {}],
        ["~~:extensions action=list", { action: "list" }],
        [
            '~~:extensions action=validate-tool id="example-tool"',
            { action: "validate-tool", id: "example-tool" }
        ],
        [
            `~~:extensions action=create-tool id="example-tool" expectedRoot=${JSON.stringify(root)}`,
            { action: "create-tool", id: "example-tool", expectedRoot: root }
        ]
    ];

    for (const [body, args] of cases) {
        const source = batch(body);
        const parsed = agent.parse(source);

        assert.equal(parsed.ok, true, parsed.error);
        assert.equal(parsed.cleanedInput, source);

        const module = parsed.modules.find(module => module.type === "extensions");

        assert.ok(module);
        assert.deepEqual(module.args, args);
        assert.equal(Object.hasOwn(module, "dynamicTool"), false);
    }
});

test("Invalid management invocations receive parser diagnostics without executing", () => {
    for (const body of [
        "~~:extensions action=enable id=example-tool",
        "~~:extensions action=grant-root",
        "~~:extensions action=validate-tool",
        "~~:extensions action=validate-tool id=../outside",
        "~~:extensions action=list id=example-tool",
        "~~:extensions action=create-tool id=example-tool",
        "~~:extensions action=create-tool id=example-tool expectedRoot=relative",
        "~~:extensions action=list activate=true"
    ]) {
        const source = batch(body);
        const parsed = agent.parse(source);

        assert.equal(parsed.ok, false, body);
        assert.equal(parsed.code, "AGENT_EXTENSION_ARGUMENT");

        const diagnostics = diagnoseAgent(source);

        assert.equal(diagnostics.ok, true);
        assert.equal(diagnostics.diagnostics.length, 1);
        assert.equal(diagnostics.diagnostics[0].code, "AGENT_EXTENSION_ARGUMENT");
    }
});

test("Management without backend configuration fails without modifying the project", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    const run = await execute(f, "~~:extensions", { configured: false });

    assert.notEqual(run.exit.code, 0);
    assert.match(run.raw, /Extension management is unavailable/);
    assert.deepEqual(fs.readdirSync(f.cwd), []);
    assert.equal(fs.existsSync(f.root), false);
});

test("Production Agent lists configured extension locations through the injected service", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    const run = await execute(f, [
        "~~:extensions",
        "~~:echo AFTER_LIST"
    ].join("\n"));

    assert.equal(run.exit.code, 0, run.raw);
    assert.match(run.raw, /"status": "missing"/);
    assert.ok(run.raw.includes(JSON.stringify(f.root)));
    assert.match(run.processed, /AFTER_LIST/);
    assert.equal(fs.existsSync(f.root), false);
    assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("Production Agent creates and validates a bundle without activating it or granting roots", {
    timeout: 15000
}, async t => {
    const f = fixture(t);

    f.createRoot();

    const run = await execute(f, [
        `~~:extensions action=create-tool id=example-tool expectedRoot=${JSON.stringify(f.root)}`,
        "~~:extensions action=validate-tool id=example-tool",
        "~~:extensions action=list",
        "~~:echo AFTER_AUTHORING"
    ].join("\n"));

    assert.equal(run.exit.code, 0, run.raw);

    const directory = path.join(f.root, "example-tool");

    assert.deepEqual(fs.readdirSync(directory).sort(), [
        "extension.json", "help.md", "index.cjs"
    ]);

    assert.match(run.raw, /"status": "definition-ready"/);
    assert.match(run.raw, /"authorizationGranted": false/);
    assert.match(run.processed, /AFTER_AUTHORING/);

    assert.deepEqual(fs.readdirSync(f.cwd), []);
    assert.equal(fs.existsSync(path.join(f.directory, "settings", "allowed-roots.json")), false);

    const dynamic = agent.parse(batch("~~:example-tool message=hello"));

    assert.equal(dynamic.ok, false);
    assert.match(dynamic.error, /Unknown Agent invocation/);
});

test("Management Help is available through the normal Agent Help registry", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    const run = await execute(f, [
        "~~:help",
        '~~:help tool="extensions"'
    ].join("\n"), { configured: false });

    assert.equal(run.exit.code, 0, run.raw);
    assert.match(run.raw, /Available tools:.*extensions/);
    assert.match(run.raw, /## Tool bundle contract/);
    assert.match(run.raw, /## Implementation interface/);
    assert.match(run.raw, /## Authorization/);
});