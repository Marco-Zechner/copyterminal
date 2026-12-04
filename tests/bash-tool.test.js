const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const { parseHotfix } = require("../agent/parser");
const { toolNames, documentation } = require("../agent/tools/registry");
const bash = require("../agent/tools/bash");
const { applyChanges } = require("../ui/agent-source");
const { languageForTool, tokenizeAgent } = require("../ui/agent-highlight");

const fence = "`".repeat(3);
const supported = ["win32", "linux"].includes(process.platform);
const nativeOptions = { skip: !supported, timeout: 15000 };
const linuxOnly = { skip: process.platform !== "linux", timeout: 15000 };

function batch(...lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

function scriptBlock(type, script) {
    return [`~~:${type}`, fence + (type === "bash" ? "bash" : "powershell"), script, fence];
}

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-tool-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function runBatch(cwd, input, options = {}) {
    const frames = [];
    const events = [];

    return new Promise((resolve, reject) => {
        const started = agent.run({
            cwd, input, ...options,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else frames.push(text);
            },
            onExit(exit) {
                resolve({ exit, output: frames.join(""), events });
            }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

test("Bash is registered with its own documentation on every platform", () => {
    assert.ok(toolNames.includes("bash"));
    assert.equal(documentation.bash, "bash/help.md");
    assert.equal(typeof bash.run, "function");
    assert.equal(typeof bash.stop, "function");
});

test("Agent parses Bash as a fenced script and preserves payload content", () => {
    const script = [
        "value='literal\\path'",
        'printf "%s\\n" "$value"',
        "# ~~:echo NOT_AN_INVOCATION"
    ].join("\n");

    const result = agent.parse(batch(...scriptBlock("bash", script), "~~:echo AFTER"));

    assert.equal(result.ok, true, result.error);

    const module = result.modules.find(item => item.type === "bash");

    assert.ok(module);
    assert.deepEqual(module.args, {});
    assert.equal(module.value, script);
    assert.equal(result.modules.filter(item => item.type === "echo").length, 1);
});

test("Bash rejects header arguments and missing fenced payloads", () => {
    const args = agent.parse(batch("~~:bash path=.", fence, "echo hello", fence));

    assert.equal(args.ok, false);
    assert.match(args.error, /bash accepts a fenced script/);

    const missing = agent.parse(batch("~~:bash", "echo hello"));

    assert.equal(missing.ok, false);
    assert.match(missing.error, /opening code fence/);
});

test("Bash remains unavailable in Hotfix", () => {
    const source = [
        "@hotfix-start",
        ...scriptBlock("bash", "echo unexpected"),
        "@hotfix-end"
    ].join("\n");

    const result = parseHotfix(source);

    assert.equal(result.ok, false);
    assert.match(result.error, /Unknown Agent invocation/);
});

test("Bash Grid edits serialize to a Bash fence and round-trip exactly", () => {
    const source = batch(...scriptBlock("bash", "echo before"));
    const original = agent.parse(source).modules.find(item => item.type === "bash");

    const value = "printf '%s\\n' 'literal\\path'\n# updated";

    const parts = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{ original, updated: { ...original, value } }]
    );

    assert.ok(parts.raw.includes(fence + "bash"));

    const reparsed = agent.parse(parts.raw);

    assert.equal(reparsed.ok, true, reparsed.error);
    assert.equal(reparsed.modules.find(item => item.type === "bash").value, value);
});

test("Bash fenced payload highlighting uses Bash even without a fence label", () => {
    const grammar = {};
    const calls = [];

    const prism = {
        languages: { bash: grammar },
        tokenize(source, language) {
            calls.push({ source, language });
            return [source];
        }
    };

    const source = batch("~~:bash", fence, "echo hello", fence);

    tokenizeAgent(source, prism);

    assert.equal(languageForTool("bash"), "bash");
    assert.ok(calls.some(call => call.language === grammar && call.source.includes("echo hello")));
});

test("Bash tool executes natively on Linux and fails structurally on Windows", nativeOptions, async t => {
    const cwd = fixture(t);
    const output = [];

    const result = await bash.run({ script: "printf 'BASH_TOOL_WORKS\\n'" }, {
        cwd, signal: AbortSignal.timeout(10000),
        onOutput(text) { output.push(text); }
    });

    if (process.platform === "win32") {
        assert.equal(result.ok, false);
        assert.match(result.error, /bash tool is unavailable on Windows/);
        assert.doesNotMatch(output.join(""), /BASH_TOOL_WORKS/);
    } else {
        assert.equal(result.ok, true, output.join(""));
        assert.match(output.join(""), /BASH_TOOL_WORKS/);
        assert.match(output.join(""), /\[bash exit 0\]/);
    }
});

test("Unavailable platform tools respect section error policies", nativeOptions, async t => {
    const cwd = fixture(t);
    const unavailable = process.platform === "win32" ? "bash" : "pwsh";

    const source = batch(
        "~~:section error=continue-next-tool timeout=10000",
        ...scriptBlock(unavailable, "echo MUST_NOT_EXECUTE"),
        "~~:echo RECOVERED",
        "~~:section error=stop timeout=10000",
        ...scriptBlock(unavailable, "echo MUST_NOT_EXECUTE"),
        "~~:echo MUST_BE_SKIPPED"
    );

    const result = await runBatch(cwd, source);

    assert.equal(result.exit.code, 1, result.output);
    assert.match(result.output, /tool is unavailable/);
    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "done", "failed", "skipped"]
    );
});

test("Linux Agent routes multiline Bash and interactive identity through the scheduler", linuxOnly, async t => {
    const cwd = fixture(t);
    const identities = [];

    const source = batch(
        "~~:section timeout=10000",
        ...scriptBlock("bash", "value=hello\nprintf '%s\\n' \"$value\" > bash-marker.txt"),
        "~~:echo COMPLETED"
    );

    const result = await runBatch(cwd, source, {
        nativeInteraction: true,
        onInputReady(capability, identity) {
            identities.push({ capability, identity });
            return {};
        }
    });

    assert.equal(result.exit.code, 0, result.output);
    assert.equal(fs.readFileSync(path.join(cwd, "bash-marker.txt"), "utf8"), "hello\n");

    assert.equal(identities.length, 1);
    assert.equal(identities[0].identity.toolName, "bash");
    assert.equal(identities[0].identity.cwd, cwd);
    assert.ok(identities[0].identity.toolId);
    assert.ok(identities[0].identity.sectionId);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["done", "done"]
    );
});