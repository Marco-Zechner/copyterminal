const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const { diagnoseAgent } = require("../agent/diagnostics");
const { parseHotfix } = require("../agent/parser");
const registry = require("../agent/tools/registry");
const help = require("../agent/tools/help");
const { resolveRgExecutable } = require("../agent/tools/rg");
const { applyChanges } = require("../ui/agent-source");
const { isReadOnlyAgentRun } = require("../agent/modules/text/git-tracking");

function wrap(lines, eol = "\n") {
    return ["@agent-start", ...lines, "@agent-end"].join(eol);
}

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-rg-integration-"));

    fs.writeFileSync(path.join(cwd, "example.cpp"), "before\nMesh UNIQUE-RG-CONTENT\nafter\n");
    fs.writeFileSync(path.join(cwd, "other.txt"), "Mesh EXCLUDED-CONTENT\n");

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function execute(lines, cwd, nativeInteraction = true) {
    return new Promise((resolve, reject) => {
        const raw = [], processed = [], events = [];
        let inputCapabilities = 0;

        const started = agent.run({
            input: wrap(lines), cwd, nativeInteraction,
            onInputReady() { inputCapabilities++; },
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else if (metadata?.stream !== "diagnostic") {
                    raw.push(text);
                    processed.push(metadata?.processedText ?? text);
                }
            },
            onExit(exit) {
                resolve({
                    exit, events, inputCapabilities,
                    raw: raw.join(""), processed: processed.join("")
                });
            }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

test("rg is registered with authoritative Help", () => {
    assert.ok(registry.toolNames.includes("rg"));
    assert.equal(registry.documentation.rg, "rg/help.md");

    const result = help.run({ tool: "rg" });

    assert.equal(result.ok, true);
    assert.match(result.output, /# rg - Search files with native ripgrep/);
    assert.match(result.output, /Standard input is unavailable/);
});

test("Agent parses structured rg arguments without rewriting source", () => {
    const invocation = `~~:rg path="src folder" pattern='class Mesh|struct Mesh' context=6 globs='["*.h","*.cpp"]'`;
    const source = wrap([invocation], "\r\n");
    const result = agent.parse(source);

    assert.equal(result.ok, true, result.error);

    const module = result.modules.find(item => item.type === "rg");

    assert.deepEqual(module.args, {
        path: "src folder", pattern: "class Mesh|struct Mesh",
        context: "6", globs: '["*.h","*.cpp"]'
    });

    assert.equal(source.slice(module.sourceStart, module.sourceEnd), invocation);
});

test("Malformed rg arguments fail parsing and live diagnostics", () => {
    for (const invocation of [
        '~~:rg pattern="hello"',
        '~~:rg path="."',
        '~~:rg path="-" pattern="hello"',
        '~~:rg path="." pattern=""',
        '~~:rg path="." pattern="hello" context=-1',
        '~~:rg path="." pattern="hello" globs="*.cpp"',
        '~~:rg path="." pattern="hello" caseSensitive=yes',
        '~~:rg path="." pattern="hello" flags="--follow"'
    ]) {
        const source = wrap(["~~:echo before", invocation]);
        const parsed = agent.parse(source);

        assert.equal(parsed.ok, false, invocation);
        assert.equal(parsed.code, "AGENT_RG_ARGUMENT");
        assert.equal(parsed.line, 3);

        const diagnostics = diagnoseAgent(source);

        assert.equal(diagnostics.ok, true);
        assert.equal(diagnostics.diagnostics.length, 1);
        assert.equal(diagnostics.diagnostics[0].severity, "error");
        assert.equal(diagnostics.diagnostics[0].code, "AGENT_RG_ARGUMENT");
    }
});

test("rg remains unavailable in Hotfix", () => {
    const source = [
        "@hotfix-" + "start",
        '~~:rg path="." pattern="hello"',
        "@hotfix-" + "end"
    ].join("\n");

    const parsed = parseHotfix(source);

    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Unknown Agent invocation/);
});

test("Rendered rg argument edits round-trip without changing surrounding source", () => {
    const source = wrap([
        '~~:rg path="." pattern="original"',
        "~~:echo unchanged"
    ], "\r\n");

    const original = agent.parse(source).modules.find(item => item.type === "rg");

    const args = {
        path: "src folder",
        pattern: String.raw`class\s+Mesh|"quoted"`,
        context: "6",
        globs: '["*.cpp","!generated/**"]',
        caseSensitive: false
    };

    const parts = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{ original, updated: { ...original, args } }]
    );

    const parsed = agent.parse(parts.raw);

    assert.equal(parsed.ok, true, parsed.error);
    assert.deepEqual(parsed.modules.find(item => item.type === "rg").args, {
        ...args, caseSensitive: "false"
    });

    assert.ok(parts.raw.endsWith("\r\n~~:echo unchanged\r\n@agent-end"));
});

test("rg contributes to read-only repository tracking", () => {
    const result = agent.parse(wrap([
        '~~:rg path="." pattern="hello"',
        '~~:read path="README.md"'
    ]));

    assert.equal(result.ok, true);
    assert.equal(isReadOnlyAgentRun(result.modules), true);

    const mixed = agent.parse(wrap([
        '~~:rg path="." pattern="hello"',
        "~~:exec Write-Output hello"
    ]));

    assert.equal(isReadOnlyAgentRun(mixed.modules), false);
});

let installedRg = null;

try {
    installedRg = resolveRgExecutable();
} catch {
    // Parser and serialization coverage does not require ripgrep.
}

const nativeOptions = { skip: !installedRg, timeout: 20000 };

test("Agent executes rg under both input policies without opening stdin", nativeOptions, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const result = await execute([
            "~~:section timeout=10000",
            `~~:rg path="." pattern="Mesh" context=1 globs='["*.cpp"]'`,
            "~~:echo AFTER-RG"
        ], cwd, nativeInteraction);

        assert.equal(result.exit.code, 0, result.raw);
        assert.equal(result.inputCapabilities, 0);
        assert.match(result.raw, /example\.cpp:2:Mesh UNIQUE-RG-CONTENT/);
        assert.doesNotMatch(result.raw, /EXCLUDED-CONTENT/);
        assert.match(result.raw, /\[rg exit 0\]/);
        assert.match(result.raw, /AFTER-RG/);

        assert.deepEqual(
            result.events.filter(event => event.event === "tool-end").map(event => event.status),
            ["done", "done"]
        );
    }
});

test("No-match rg result does not trigger a section error policy", nativeOptions, async t => {
    const result = await execute([
        "~~:section timeout=10000 error=stop",
        '~~:rg path="." pattern="NOT_PRESENT_ANYWHERE"',
        "~~:echo CONTINUED-AFTER-NO-MATCH"
    ], fixture(t));

    assert.equal(result.exit.code, 0, result.raw);
    assert.match(result.raw, /\[NO MATCHES\]/);
    assert.match(result.raw, /\[rg exit 1\]/);
    assert.match(result.raw, /CONTINUED-AFTER-NO-MATCH/);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["done", "done"]
    );
});

test("Invalid native regex follows section continuation policy", nativeOptions, async t => {
    const result = await execute([
        "~~:section timeout=10000 error=continue-next-tool",
        '~~:rg path="." pattern="["',
        "~~:echo CONTINUED-AFTER-FAILURE"
    ], fixture(t));

    assert.equal(result.exit.code, 1, result.raw);
    assert.match(result.raw, /\[rg exit 2\]/);
    assert.match(result.raw, /CONTINUED-AFTER-FAILURE/);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "done"]
    );
});

test("Ripgrep output participates in section budgets without losing Raw results", nativeOptions, async t => {
    const result = await execute([
        "~~:section timeout=10000 maxOutputChars=0",
        '~~:rg path="." pattern="Mesh"',
        "~~:section",
        "~~:echo AFTER-BUDGET"
    ], fixture(t));

    assert.equal(result.exit.code, 0, result.raw);
    assert.match(result.raw, /UNIQUE-RG-CONTENT/);
    assert.doesNotMatch(result.processed, /UNIQUE-RG-CONTENT/);
    assert.match(result.processed, /AFTER-BUDGET/);
});