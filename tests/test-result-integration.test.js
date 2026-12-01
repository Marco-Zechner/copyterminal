const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");

const { createTestResultCapture } = require("../test-results/capture");
const { attachPowerShellStreams } = require("../shell/powershell");
const { createProcessTool } = require("../agent/tools/process-tool");
const { success } = require("../agent/tools/tool-result");

const processor = require("../agent/modules/text/processor");
const shell = require("../shell");

const SPEC = [
    "ℹ tests 3",
    "ℹ suites 0",
    "ℹ pass 2",
    "ℹ fail 0",
    "ℹ cancelled 0",
    "ℹ skipped 1",
    "ℹ todo 0",
    "ℹ duration_ms 12.5"
].join("\n");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-test-integration-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const passing = path.join(directory, "passing.test.js");
    const failing = path.join(directory, "failing.test.js");

    fs.writeFileSync(passing, [
        'const test = require("node:test");',
        'test("passing", () => {});',
        'test("skipped", { skip: true }, () => {});'
    ].join("\n"));

    fs.writeFileSync(failing, [
        'const test = require("node:test");',
        'test("passing", () => {});',
        'test("failing", () => { throw new Error("Intentional fixture failure"); });'
    ].join("\n"));

    return { directory, passing, failing };
}

function quotePowerShell(value) {
    return "'" + value.replace(/'/g, "''") + "'";
}

function command(file, reporter = "spec") {
    // The outer Node test runner sets NODE_TEST_CONTEXT.
    // Explicitly remove it from the fixture's PowerShell environment.
    // Modern PowerShell and .NET can retain empty environment variables.
    return [
        "Remove-Item Env:NODE_TEST_CONTEXT -ErrorAction SilentlyContinue",
        "if (Test-Path Env:NODE_TEST_CONTEXT) { throw 'Nested test environment cleanup failed' }",
        `& ${quotePowerShell(process.execPath)} --test --test-reporter=${reporter} ${quotePowerShell(file)}`
    ].join("; ");
}

function runAgent(input, cwd, tools) {
    return new Promise((resolve, reject) => {
        const events = [];
        const output = [];

        const result = processor.run({
            input, cwd, tools,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else output.push(String(text ?? ""));
            },
            onExit(result) {
                resolve({ result, events, output: output.join("") });
            }
        });

        if (!result?.ok) reject(new Error(result?.error ?? "Agent failed to start"));
    });
}

function runShell(input, cwd) {
    return new Promise((resolve, reject) => {
        const output = [];

        const result = shell.run({
            input, cwd,
            onOutput(text, metadata) {
                if (metadata?.stream !== "diagnostic") {
                    output.push(String(text ?? ""));
                }
            },
            onExit(result) {
                resolve({ result, output: output.join("") });
            }
        });

        if (!result?.ok) reject(new Error(result?.error ?? "Shell failed to start"));
    });
}

function toolEndEvents(events) {
    return events.filter(event => event.event === "tool-end");
}

test("Original output capture works independently of the visible output consumer", () => {
    const child = {
        stdout: new PassThrough(),
        stderr: new PassThrough()
    };

    const capture = createTestResultCapture();

    // Simulate a downstream consumer that discards every visible output line.
    const streams = attachPowerShellStreams(child, () => {}, capture.push);
    const bytes = Buffer.from(SPEC, "utf8");

    // Includes splits inside UTF-8 characters, not just JavaScript strings.
    for (let offset = 0; offset < bytes.length; offset++) {
        child.stdout.write(bytes.subarray(offset, offset + 1));
    }

    streams.finish();

    const detected = capture.finish({ exitCode: 0 });

    assert.equal(detected.results.length, 1);
    assert.equal(detected.results[0].passed, 2);
    assert.equal(detected.results[0].skipped, 1);
    assert.equal(detected.results[0].total, 3);

    child.stdout.destroy();
    child.stderr.destroy();
});

test("PowerShell diagnostic JSON is excluded from test detection", () => {
    const child = {
        stdout: new PassThrough(),
        stderr: new PassThrough()
    };

    const captured = [];
    const visible = [];

    const streams = attachPowerShellStreams(
        child,
        (text, metadata) => visible.push({ text, stream: metadata.stream }),
        (text, source) => captured.push({ text, source })
    );

    child.stdout.write("human stdout\n");
    child.stderr.write("human stderr\n");

    child.stderr.write("[CopyTerminal diagnostic] " + JSON.stringify({
        type: "error", message: SPEC
    }) + "\n");

    streams.finish();

    assert.deepEqual(captured, [
        { text: "human stdout\n", source: "stdout" },
        { text: "human stderr\n", source: "stderr" }
    ]);

    assert.equal(visible.filter(item => item.stream === "diagnostic").length, 1);

    child.stdout.destroy();
    child.stderr.destroy();
});

test("Detection failures cannot propagate into execution output handling", () => {
    const capture = createTestResultCapture({
        adapters: [() => ({
            line() {
                throw new Error("Simulated adapter failure");
            }
        })]
    });

    assert.doesNotThrow(() => capture.push("some output\n"));
    assert.doesNotThrow(() => capture.push("more output\n"));

    const result = capture.finish();

    assert.equal(result.error, "Simulated adapter failure");
    assert.deepEqual(result.results, []);
    assert.equal(capture.finish(), result);
});

test("Incomplete results retain the final interruption reason", () => {
    const capture = createTestResultCapture();

    capture.push("ℹ tests 10\nℹ pass 2\nOther console output\n");

    const [result] = capture.finish({ interrupted: true }).results;

    assert.equal(result.completion, "incomplete");
    assert.equal(result.termination, "interrupted");
    assert.equal(result.passed, 2);
    assert.equal(result.failed, null);
});

test("Ordinary commands do not produce empty test-result metadata", () => {
    const capture = createTestResultCapture();

    capture.push("Ordinary console output\n");

    assert.equal(capture.finish({ exitCode: 0 }), null);
    assert.equal(capture.finish(), null);
});

test("Agent process tools associate test results with their unique tool IDs", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, passing } = fixture(t);
    const processTool = createProcessTool("exec");

    const run = await runAgent([
        { type: "exec", value: command(passing, "spec") },
        { type: "exec", value: command(passing, "tap") }
    ], directory, { exec: processTool });

    assert.equal(run.result.code, 0, run.output);

    const events = toolEndEvents(run.events);

    assert.equal(events.length, 2);
    assert.equal(events[0].toolId, "agent-tool-1");
    assert.equal(events[1].toolId, "agent-tool-2");

    for (const event of events) {
        assert.equal(event.status, "done");
        assert.ok(event.testResults, `Missing test results for ${event.toolId}:\n${run.output}`);
        assert.equal(event.testResults.results.length, 1);

        const result = event.testResults.results[0];

        assert.equal(result.passed, 1);
        assert.equal(result.failed, 0);
        assert.equal(result.skipped, 1);
        assert.equal(result.total, 2);
    }

    assert.equal(events[0].testResults.results[0].format, "spec");
    assert.equal(events[1].testResults.results[0].format, "tap");
});

test("Agent failing tests preserve both test statistics and tool failure status", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, failing } = fixture(t);

    const run = await runAgent([
        { type: "exec", value: command(failing) }
    ], directory, { exec: createProcessTool("exec") });

    assert.notEqual(run.result.code, 0, run.output);

    const [event] = toolEndEvents(run.events);

    assert.equal(event.status, "failed");
    assert.equal(event.exitCode, 1);

    assert.ok(event.testResults, `Missing Agent test results:\n${run.output}`);

    const [result] = event.testResults.results;

    assert.equal(result.passed, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.total, 2);
    assert.equal(result.outcome, "failed");
    assert.equal(result.completion, "complete");
});

test("Returned file contents are not mistaken for executed test results", async t => {
    const { directory } = fixture(t);

    const run = await runAgent([
        { type: "read", args: { path: "example.log" } }
    ], directory, {
        read: {
            run: () => success(SPEC)
        }
    });

    assert.equal(run.result.code, 0, run.output);

    const [event] = toolEndEvents(run.events);

    assert.equal(event.status, "done");
    assert.equal(event.testResults, undefined);
});

test("Shell execution includes normalized test results without changing its exit code", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, passing } = fixture(t);

    const run = await runShell(command(passing), directory);

    assert.equal(run.result.code, 0, run.output);
    assert.ok(run.result.testResults, `Missing Shell test results:\n${run.output}`);
    assert.equal(run.result.testResults.results.length, 1);

    assert.ok(run.result.testResults, `Missing Shell test results:\n${run.output}`);

    const [result] = run.result.testResults.results;

    assert.equal(result.passed, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.skipped, 1);
    assert.equal(result.total, 2);
});

test("Shell failing tests retain their real process exit code and test counts", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, failing } = fixture(t);

    const run = await runShell(command(failing), directory);

    assert.equal(run.result.code, 1, run.output);

    assert.ok(run.result.testResults, `Missing Shell test results:\n${run.output}`);

    const [result] = run.result.testResults.results;

    assert.equal(result.passed, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.total, 2);
    assert.equal(result.outcome, "failed");
});

test("Agent output budgets and line truncation do not discard detected test counts", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, passing } = fixture(t);

    const run = await runAgent([
        { type: "section", args: { title: "Output budget", maxOutputChars: 0 } },
        { type: "exec", value: command(passing, "spec") },
        { type: "section", args: { title: "Line truncation", maxLineLength: 8 } },
        { type: "exec", value: command(passing, "tap") }
    ], directory, { exec: createProcessTool("exec") });

    assert.equal(run.result.code, 0, run.output);

    const tools = toolEndEvents(run.events);

    assert.equal(tools.length, 2);

    for (const tool of tools) {
        assert.ok(tool.testResults, run.output);
        assert.equal(tool.testResults.results.length, 1);

        const [result] = tool.testResults.results;

        assert.equal(result.passed, 1);
        assert.equal(result.failed, 0);
        assert.equal(result.skipped, 1);
        assert.equal(result.total, 2);
    }

    const sections = run.events.filter(event => event.event === "section-end");

    const budget = sections.find(event => event.sectionId === "agent-section-1");
    const truncated = sections.find(event => event.sectionId === "agent-section-2");

    assert.ok(budget?.outputStats?.omittedChars > 0, "Output budget was not exercised");
    assert.ok(truncated?.outputStats?.truncatedLines > 0, "Line truncation was not exercised");
});

test("Several test executions within one Shell command remain distinguishable", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const { directory, passing } = fixture(t);

    const script = [
        command(passing, "spec"),
        command(passing, "tap")
    ].join("\n");

    const run = await runShell(script, directory);

    assert.equal(run.result.code, 0, run.output);
    assert.ok(run.result.testResults, `Missing multiple Shell test results:\n${run.output}`);
    assert.equal(run.result.testResults.results.length, 2);

    assert.deepEqual(run.result.testResults.results.map(result => result.format), [
        "spec", "tap"
    ]);

    assert.deepEqual(run.result.testResults.results.map(result => result.total), [
        2, 2
    ]);
});