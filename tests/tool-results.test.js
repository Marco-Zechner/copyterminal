const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const processor = require("../agent/modules/text/processor");
const { success, failure, validateToolResult } = require("../agent/tools/tool-result");

const echo = require("../agent/tools/echo");
const read = require("../agent/tools/read");
const write = require("../agent/tools/write");
const remove = require("../agent/tools/delete");
const replace = require("../agent/tools/replace");
const overwriteLines = require("../agent/tools/overwrite-lines");
const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");
const section = require("../agent/tools/section");
const git = require("../agent/tools/git");
const pwsh = require("../agent/tools/pwsh");

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-results-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function assertSuccess(result) {
    validateToolResult(result);
    assert.equal(result.ok, true, result.error);

    return result;
}

function assertFailure(result) {
    validateToolResult(result);
    assert.equal(result.ok, false);
    assert.ok(result.error.length);

    return result;
}

function startRun(input, tools, cwd) {
    const output = [];
    const events = [];

    let resolveExit;

    const done = new Promise(resolve => {
        resolveExit = resolve;
    });

    const started = processor.run({
        input,
        tools,
        cwd,
        onOutput: (text, metadata) => {
            if (metadata?.event) events.push(metadata);
            else if (metadata?.stream !== "diagnostic") output.push(text);
        },
        onExit: resolveExit
    });

    assert.equal(started.ok, true, started.error);

    return { done, output, events };
}

test("all synchronous tools return explicit successful results", t => {
    const cwd = fixture(t);
    const context = { cwd, validCodeBlock: true, onOutput: () => {} };

    assert.match(assertSuccess(echo.run("hello")).output, /hello/);

    assertSuccess(write.run({ path: "file.txt", content: "one\ntwo\nthree" }, context));

    assert.match(assertSuccess(read.run({ path: "file.txt" }, context)).output, /one/);

    assertSuccess(replace.run({
        path: "file.txt", oldContent: "two", newContent: "second", count: 1
    }, context));

    assertSuccess(overwriteLines.run({
        path: "file.txt", start: 2, endExclude: 3, content: "third"
    }, context));

    assert.match(assertSuccess(tree.run({ path: ".", all: true }, context)).output, /file\.txt/);

    assert.match(assertSuccess(search.run({
        path: ".", query: "second", all: true
    }, context)).output, /second/);

    const events = [];

    const sectionResult = section.run({ title: "Example", sectionId: "section-1" }, {
        onOutput: (text, metadata) => events.push(metadata)
    });

    assertSuccess(sectionResult);
    assert.equal(sectionResult.output, undefined);
    assert.equal(events[0].event, "section-start");

    assertSuccess(remove.run({ path: "file.txt", "has-lines": 3 }, context));

    assert.equal(fs.existsSync(path.join(cwd, "file.txt")), false);
});

test("validation failures return structured failures without modifying files", async t => {
    const cwd = fixture(t);
    const context = { cwd, validCodeBlock: true, onOutput: () => {} };

    assertFailure(read.run({ path: "missing.txt" }, context));
    assertFailure(remove.run({ path: "missing.txt" }, context));
    assertFailure(tree.run({ path: "missing" }, context));
    assertFailure(search.run({ path: ".", query: "" }, context));
    assertFailure(echo.run(null));
    assertFailure(section.run({ title: "" }, context));
    assertFailure(await git.run("", context));
    assertFailure(await pwsh.run({}, context));

    assertFailure(write.run({
        path: "invalid/file.txt", content: null
    }, context));

    assert.equal(fs.existsSync(path.join(cwd, "invalid")), false);

    assertSuccess(write.run({ path: "file.txt", content: "original" }, context));

    assertFailure(write.run({ path: "file.txt", content: "overwrite" }, context));

    assertFailure(replace.run({
        path: "file.txt", oldContent: "", newContent: "replacement"
    }, context));

    assertFailure(overwriteLines.run({
        path: "file.txt", start: 0, endExclude: 1, startsWith: "wrong", content: "replacement"
    }, context));

    assertFailure(remove.run({ path: "file.txt", "has-lines": 2 }, context));

    assert.equal(fs.readFileSync(path.join(cwd, "file.txt"), "utf8"), "original");
});

test("the processor rejects missing and malformed results and continues after failures", async t => {
    const cwd = fixture(t);

    const tools = {
        missing: { run: () => undefined },
        legacy: { run: () => "legacy string" },
        invalid: { run: () => ({ ok: true, output: 123 }) },
        inconsistent: { run: () => ({ ok: true, exitCode: 7 }) },
        thrown: { run: () => { throw new Error("expected exception"); } },
        failed: { run: () => failure("expected structured failure", undefined, 9) },
        good: { run: () => success("FINAL SUCCESS\r\n", 0) }
    };

    const run = startRun(Object.keys(tools).map(type => ({ type, value: "" })), tools, cwd);
    const exit = await run.done;

    assert.equal(exit.code, 1);

    const output = run.output.join("");

    assert.match(output, /Invalid tool result/);
    assert.match(output, /expected exception/);
    assert.match(output, /expected structured failure/);
    assert.match(output, /FINAL SUCCESS/);
    assert.match(output, /Tool calls requested: 7/);
    assert.match(output, /Tool calls returned: 6/);
    assert.match(output, /Tool execution failures \(thrown\/structured\): 6/);

    const endings = run.events.filter(event => event.event === "tool-end");

    assert.deepEqual(endings.map(event => event.status), [
        "failed", "failed", "failed", "failed", "failed", "failed", "done"
    ]);

    assert.equal(endings[5].exitCode, 9);
    assert.equal(endings[6].exitCode, 0);
});

test("streamed output is not duplicated by returned tool output", async t => {
    const cwd = fixture(t);

    const tools = {
        duplicate: {
            run(args, context) {
                context.onOutput("UNIQUE-DUPLICATE-TEXT\r\n");

                return success("UNIQUE-DUPLICATE-TEXT\r\n");
            }
        },
        streamed: {
            run(args, context) {
                context.onOutput("[ERROR] This is ordinary text.\r\n");

                return success(undefined, 0);
            }
        },
        returned: {
            run() {
                return success("RETURNED-OUTPUT\r\n");
            }
        }
    };

    const run = startRun(Object.keys(tools).map(type => ({ type })), tools, cwd);

    assert.equal((await run.done).code, 1);

    const output = run.output.join("");

    assert.equal(output.split("UNIQUE-DUPLICATE-TEXT").length - 1, 1);
    assert.equal(output.split("RETURNED-OUTPUT").length - 1, 1);
    assert.match(output, /cannot both stream and return/);

    assert.deepEqual(run.events.filter(event => event.event === "tool-end").map(event => event.status), [
        "failed", "done", "done"
    ]);
});

test("stopping an Agent run aborts the tool and retains the execution lock until settlement", async t => {
    const cwd = fixture(t);

    let release;
    let observedSignal;
    let subsequentStarted = false;

    const tools = {
        slow: {
            run(args, context) {
                observedSignal = context.signal;

                return new Promise(resolve => {
                    release = resolve;
                });
            }
        },
        next: {
            run() {
                subsequentStarted = true;
                return success("NEXT TOOL\r\n");
            }
        }
    };

    const run = startRun([{ type: "slow" }, { type: "next" }], tools, cwd);

    let finished = false;

    run.done.then(() => { finished = true; });

    assert.ok(observedSignal instanceof AbortSignal);
    assert.equal(observedSignal.aborted, false);

    assert.equal(processor.stop().ok, true);
    assert.equal(observedSignal.aborted, true);
    assert.equal(processor.stop().ok, true);

    const overlapping = processor.run({
        input: [],
        tools,
        cwd,
        onOutput: () => {},
        onExit: () => {}
    });

    assert.equal(overlapping.ok, false);
    assert.match(overlapping.error, /already running/);
    assert.equal(finished, false);

    release(failure("Cancelled."));

    const exit = await run.done;

    assert.equal(exit.signal, "stopped");
    assert.equal(subsequentStarted, false);
    assert.match(run.output.join(""), /Tool calls returned: 1/);
    assert.match(run.output.join(""), /Tool execution failures \(thrown\/structured\): 0/);

    assert.deepEqual(run.events.filter(event => event.event === "tool-end").map(event => event.status), [
        "interrupted"
    ]);

    const freshRun = startRun([{ type: "next" }], tools, cwd);

    assert.equal((await freshRun.done).code, 0);
    assert.equal(subsequentStarted, true);
});

test("real PowerShell and Git processes return actual exit codes and distinguish warnings from failures", {
    skip: process.platform !== "win32",
    timeout: 30000
}, async t => {
    const cwd = fixture(t);

    const output = [];
    const context = {
        cwd,
        onOutput: (text, metadata) => {
            if (metadata?.stream !== "diagnostic") output.push(text);
        }
    };

    const normal = assertSuccess(await pwsh.run({
        script: "Write-Output '[ERROR] ordinary text'"
    }, context));

    assert.equal(normal.exitCode, 0);

    const failed = assertFailure(await pwsh.run({
        script: "exit 7"
    }, context));

    assert.equal(failed.exitCode, 7);

    const diagnostic = assertFailure(await pwsh.run({
        script: "Write-Error 'expected nonterminating error' -ErrorAction Continue; Write-Output 'continued'"
    }, context));

    assert.match(diagnostic.error, /expected nonterminating error/);

    assert.equal(assertSuccess(await git.run("init -q", context)).exitCode, 0);

    fs.writeFileSync(path.join(cwd, "warning.txt"), "line one\nline two\n");

    const warning = assertSuccess(await git.run(
        "-c core.autocrlf=true -c core.safecrlf=warn add -- warning.txt", context
    ));

    assert.equal(warning.exitCode, 0);

    const missing = assertFailure(await git.run(
        "rev-parse --verify refs/heads/__copyterminal_missing_test__", context
    ));

    assert.ok(Number.isInteger(missing.exitCode));
    assert.notEqual(missing.exitCode, 0);

    assert.match(output.join(""), /warning:/i);
    assert.match(output.join(""), /\[ERROR\] ordinary text/);
    assert.match(output.join(""), /continued/);
});

test("cancelling a real PowerShell process waits for close and allows subsequent execution", {
    skip: process.platform !== "win32",
    timeout: 25000
}, async t => {
    const cwd = fixture(t);
    const controller = new AbortController();
    const output = [];

    const context = {
        cwd,
        signal: controller.signal,
        onOutput: text => output.push(text)
    };

    const pending = pwsh.run({
        script: "Start-Sleep -Seconds 15; Write-Output 'SHOULD-NOT-EXECUTE'"
    }, context);

    controller.abort();

    const interrupted = assertFailure(await pending);

    assert.match(interrupted.error, /cancelled/i);
    assert.doesNotMatch(output.join(""), /SHOULD-NOT-EXECUTE/);
    assert.match(output.join(""), /\[pwsh exit /);

    const next = assertSuccess(await pwsh.run({
        script: "Write-Output 'AFTER-CANCELLATION'"
    }, {
        cwd,
        onOutput: text => output.push(text)
    }));

    assert.equal(next.exitCode, 0);
    assert.match(output.join(""), /AFTER-CANCELLATION/);
});