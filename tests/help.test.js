const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const agent = require("../agent");
const help = require("../agent/tools/help");
const registry = require("../agent/tools/registry");
const { applyChanges } = require("../ui/agent-source");
const { validateToolResult } = require("../agent/tools/tool-result");

function wrap(lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

function content(result) {
    validateToolResult(result);

    return result.output.slice(
        result.structuralPrefixChars ?? 0,
        result.output.length - (result.structuralSuffixChars ?? 0)
    );
}

test("Help lists registered tools separately from documentation-only topics", () => {
    const result = help.run();

    assert.equal(result.ok, true);

    const output = content(result);
    const tools = output.match(/^Available tools: (.+)$/m)[1].trim().split(", ");
    const topics = output.match(/^Documentation-only topics: (.+)$/m)[1].trim().split(", ");

    assert.deepEqual(tools, registry.toolNames);
    assert.deepEqual(topics, registry.topicNames);

    assert.ok(tools.includes("help"));
    assert.ok(!tools.includes("section"));
    assert.ok(!tools.includes("compression"));
    assert.ok(topics.includes("section"));
    assert.ok(topics.includes("compression"));
});

test("Help retrieves its actual Markdown documentation", () => {
    const result = help.run({ tool: "help" });
    const expected = fs.readFileSync(path.join(__dirname, "../agent/tools/help/help.md"), "utf8");

    assert.equal(result.ok, true);
    assert.equal(content(result), expected);
});

test("Every registered executable tool and documentation topic have authoritative documentation", () => {
    for (const name of [...registry.toolNames, ...registry.topicNames]) {
        const expected = fs.readFileSync(
            path.join(__dirname, "../agent/tools", registry.documentation[name]), "utf8"
        );

        assert.ok(expected.startsWith(`# ${name} -`), `Missing documentation heading for ${name}`);
        assert.match(expected, /## Purpose/);
        assert.match(expected, /## Syntax/);

        const result = help.run({ tool: name });

        assert.equal(result.ok, true, result.error);
        assert.equal(content(result), expected);
    }
});

function executeHelp(lines, cwd = process.cwd()) {
    return new Promise(resolve => {
        const raw = [];
        const processed = [];
        const events = [];

        const started = agent.run({
            input: wrap(lines), cwd,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else if (metadata?.stream !== "diagnostic") {
                    raw.push(text);
                    processed.push(metadata?.processedText ?? text);
                }
            },
            onExit(exit) {
                resolve({
                    exit, events,
                    raw: raw.join(""),
                    processed: processed.join("")
                });
            }
        });

        assert.equal(started.ok, true, started.error);
    });
}

test("Help executes through the real Agent processor and returns documentation independently of the project root", async t => {
    const os = require("node:os");
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-help-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    fs.mkdirSync(path.join(cwd, "agent/tools/read"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "agent/tools/read/help.md"), "SHADOW-DOCUMENTATION");

    const result = await executeHelp([
        "~~:help",
        '~~:help tool="read"',
        '~~:help tool="section"',
        '~~:help tool="compression"',
        '~~:echo AFTER-HELP'
    ], cwd);

    assert.equal(result.exit.code, 0, result.raw);
    assert.match(result.raw, /Available tools:/);
    assert.match(result.raw, /# read - Read a text file/);
    assert.match(result.raw, /# section - Execution and output configuration directive/);
    assert.match(result.raw, /# compression - Processed output encoding/);
    assert.match(result.raw, /(?:^|\r?\n)AFTER-HELP\r?\n/);
    assert.doesNotMatch(result.raw, /SHADOW-DOCUMENTATION/);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["done", "done", "done", "done", "done"]
    );
});

test("Help failures participate in section error policies", async () => {
    const result = await executeHelp([
        "~~:section error=continue-next-tool",
        '~~:help tool="../file-utils.js"',
        '~~:help tool="help"',
        "~~:section error=stop",
        '~~:help tool="unknown"',
        "~~:echo SKIPPED"
    ]);

    assert.equal(result.exit.code, 1);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "done", "failed", "skipped"]
    );

    assert.match(result.raw, /Unknown documentation name/);
    assert.match(result.raw, /Available tools:/);
    assert.doesNotMatch(result.raw, /(?:^|\r?\n)SKIPPED\r?\n/);
});

test("Help documentation respects section limits without losing Raw content", async () => {
    const result = await executeHelp([
        "~~:section maxOutputChars=0",
        '~~:help tool="read"',
        "~~:section",
        "~~:echo AFTER-LIMIT"
    ]);

    assert.equal(result.exit.code, 0);
    assert.match(result.raw, /# read - Read a text file/);
    assert.doesNotMatch(result.processed, /# read - Read a text file/);
    assert.match(result.processed, /(?:^|\r?\n)AFTER-LIMIT\r?\n/);
});

test("Help rejects unknown names, arbitrary paths and prototype properties", () => {
    for (const name of [
        "", "READ", "unknown",
        "../file-utils.js", "..\\file-utils.js",
        "read/help.md", "/etc/passwd",
        "C:\\Windows\\win.ini", "constructor",
        "prototype", "__proto__", "toString",
        null, 42, {}, ["read"]
    ]) {
        const result = help.run({ tool: name });

        validateToolResult(result);

        assert.equal(result.ok, false);
        assert.match(result.error, /Unknown documentation name/);
        assert.match(content(result), /Available tools:/);

        for (const tool of registry.toolNames) {
            assert.ok(content(result).includes(tool));
        }
    }
});

test("Help rejects unsupported arguments instead of accepting filesystem paths", () => {
    for (const args of [
        { path: "secret.txt" },
        { tool: "read", path: "secret.txt" },
        { name: "read" },
        null,
        "read",
        []
    ]) {
        const result = help.run(args);

        validateToolResult(result);
        assert.equal(result.ok, false);
    }
});

test("Help participates in cancellation checkpoints", () => {
    const controller = new AbortController();

    controller.abort();

    const result = help.run({ tool: "help" }, { signal: controller.signal });

    validateToolResult(result);
    assert.equal(result.ok, false);
    assert.match(result.error, /abort/i);
});

test("Help is an executable invocation while compression remains documentation-only", () => {
    const result = agent.parse(wrap([
        "~~:help",
        '~~:help tool="read"',
        '~~:help tool="section"',
        '~~:help tool="compression"'
    ]));

    assert.equal(result.ok, true, result.error);

    const modules = result.modules.filter(item => item.type === "help");

    assert.equal(modules.length, 4);
    assert.deepEqual(modules.map(item => item.args), [
        {},
        { tool: "read" },
        { tool: "section" },
        { tool: "compression" }
    ]);

    assert.equal(agent.parse(wrap(["~~:compression"])).ok, false);
});

test("Help arguments round-trip through rendered source edits", () => {
    const source = wrap(['~~:help tool="read"', "~~:echo unchanged"]);
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const original = parsed.modules.find(item => item.type === "help");

    for (const args of [{ tool: "section" }, { tool: "compression" }, {}]) {
        const parts = applyChanges(
            { prefix: "", raw: source, suffix: "" },
            [{ original, updated: { ...original, args } }]
        );

        const reparsed = agent.parse(parts.raw);

        assert.equal(reparsed.ok, true, reparsed.error);
        assert.deepEqual(reparsed.modules.find(item => item.type === "help").args, args);
        assert.ok(parts.raw.includes("~~:echo unchanged"));
    }
});