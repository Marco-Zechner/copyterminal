const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const processor = require("../agent/modules/text/processor");
const agent = require("../agent");
const { success, failure } = require("../agent/tools/tool-result");

function directive(args = {}) {
    return { type: "section", args };
}

function call(type, value = "") {
    return { type, value };
}

function start(input, tools, cwd, runner = processor) {
    const events = [];
    const output = [];

    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const result = runner.run({
        input,
        tools,
        cwd,
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else if (metadata?.stream !== "diagnostic") output.push(text);
        },
        onExit: resolveExit
    });

    assert.equal(result.ok, true, result.error);

    return { done, events, output };
}

function statuses(run, name) {
    return run.events.filter(event => event.event === name).map(event => event.status);
}

function waitForAbort(signal, callback = () => {}) {
    return new Promise(resolve => {
        const abort = () => {
            callback();
            resolve(failure("Cancelled"));
        };

        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
    });
}

test("every tool shares the same cumulative deadline and later sections reset it", async () => {
    const deadlines = [];
    const remaining = [];
    const executed = [];

    const run = start([
        directive({ timeout: "300", error: "skip-section" }),
        call("first"),
        call("second"),
        call("later", "skipped"),
        directive(),
        call("later", "next section")
    ], {
        first: {
            async run(value, context) {
                deadlines.push(context.deadline);
                remaining.push(context.remainingTime());
                executed.push("first");

                await new Promise(resolve => setTimeout(resolve, 70));

                context.checkpoint();
                return success();
            }
        },
        second: {
            run(value, context) {
                deadlines.push(context.deadline);
                remaining.push(context.remainingTime());
                executed.push("second");

                return waitForAbort(context.signal);
            }
        },
        later: {
            run(value, context) {
                executed.push(value);
                assert.equal(context.deadline, Infinity);
                assert.equal(context.remainingTime(), Infinity);

                return success();
            }
        }
    });

    assert.equal((await run.done).code, 1);
    assert.deepEqual(executed, ["first", "second", "next section"]);
    assert.equal(deadlines.length, 2);
    assert.equal(deadlines[0], deadlines[1]);
    assert.ok(Number.isFinite(deadlines[0]));
    assert.ok(remaining[1] < remaining[0]);

    assert.deepEqual(statuses(run, "tool-end"), ["done", "interrupted", "skipped", "done"]);
    assert.deepEqual(statuses(run, "section-end"), ["interrupted", "done"]);

    assert.match(run.output.join(""), /Sections timed out: 1/);
    assert.match(run.output.join(""), /Tool calls interrupted: 1/);
    assert.match(run.output.join(""), /Tool calls skipped: 1/);
});

test("timeout with default stop policy skips the rest of the entire run", async () => {
    let executed = false;

    const run = start([
        directive({ timeout: "40" }),
        call("slow"),
        call("later"),
        directive(),
        call("later")
    ], {
        slow: { run: (value, context) => waitForAbort(context.signal) },
        later: {
            run() {
                executed = true;
                return success();
            }
        }
    });

    const exit = await run.done;

    assert.equal(exit.signal, "timeout");
    assert.equal(exit.code, null);
    assert.equal(executed, false);

    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "skipped"]);
    assert.deepEqual(statuses(run, "section-end"), ["interrupted", "skipped"]);

    assert.match(run.output.join(""), /Sections timed out: 1/);
});

test("continue-next-tool still ends a section when its cumulative deadline expires", async () => {
    const executed = [];

    const run = start([
        directive({ timeout: "40", error: "continue-next-tool" }),
        call("slow"),
        call("later", "skipped"),
        directive(),
        call("later", "next")
    ], {
        slow: { run: (value, context) => waitForAbort(context.signal) },
        later: {
            run(value) {
                executed.push(value);
                return success();
            }
        }
    });

    const exit = await run.done;

    assert.equal(exit.code, 1);
    assert.equal(exit.signal, null);
    assert.deepEqual(executed, ["next"]);

    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "done"]);
});

test("timeouts retain the execution lock until cancelled work has settled", async () => {
    let release;
    let notifyAbort;
    let nextStarted = false;

    const aborted = new Promise(resolve => { notifyAbort = resolve; });

    const run = start([
        directive({ timeout: "40", error: "skip-section" }),
        call("slow"),
        directive(),
        call("next")
    ], {
        slow: {
            run(value, context) {
                return new Promise(resolve => {
                    release = resolve;

                    context.signal.addEventListener("abort", notifyAbort, { once: true });
                });
            }
        },
        next: {
            run() {
                nextStarted = true;
                return success();
            }
        }
    });

    await aborted;

    try {
        assert.equal(nextStarted, false);

        const overlapping = processor.run({
            input: [], tools: {}, onOutput() {}, onExit() {}
        });

        assert.equal(overlapping.ok, false);
    } finally {
        release(failure("Cancellation completed"));
    }

    assert.equal((await run.done).code, 1);
    assert.equal(nextStarted, true);
});

test("monotonic checkpoints detect expired deadlines during synchronous work", async () => {
    let checkpointPassed = false;
    let aborted = false;

    const run = start([
        directive({ timeout: "40" }),
        call("busy")
    ], {
        busy: {
            run(value, context) {
                while (performance.now() < context.deadline + 5) {}

                try {
                    context.checkpoint();
                    checkpointPassed = true;
                    return success();
                } finally {
                    aborted = context.signal.aborted;
                }
            }
        }
    });

    assert.equal((await run.done).signal, "timeout");
    assert.equal(checkpointPassed, false);
    assert.equal(aborted, true);

    assert.deepEqual(statuses(run, "tool-end"), ["interrupted"]);
});

test("section timers are cleared after successful completion", async () => {
    let lateAbort = false;

    const first = start([
        directive({ timeout: "100" }),
        call("fast")
    ], {
        fast: {
            run(value, context) {
                context.signal.addEventListener("abort", () => { lateAbort = true; });
                return success();
            }
        }
    });

    assert.equal((await first.done).code, 0);

    const second = start([
        call("slow")
    ], {
        slow: {
            async run() {
                await new Promise(resolve => setTimeout(resolve, 130));
                return success();
            }
        }
    });

    assert.equal((await second.done).code, 0);
    assert.equal(lateAbort, false);

    assert.match(second.output.join(""), /Sections timed out: 0/);
});

test("timeouts cancel real Windows PowerShell processes before continuing", {
    skip: process.platform !== "win32",
    timeout: 15000
}, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-timeout-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    const source = [
        "@agent-start",
        "~~:section timeout=1200 error=skip-section",
        "~~:pwsh",
        "```powershell",
        "Start-Sleep -Seconds 6",
        "Set-Content -LiteralPath 'unexpected.txt' -Value 'Should not execute'",
        "```",
        "~~:echo SKIPPED",
        "~~:section title=Next",
        "~~:echo AFTER-TIMEOUT",
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);
    assert.equal(parsed.ok, true, parsed.error);

    const startedAt = performance.now();
    const run = start(parsed.cleanedInput, undefined, cwd, agent);

    const exit = await run.done;

    assert.equal(exit.code, 1);
    assert.ok(performance.now() - startedAt < 6000);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "done"]);
    assert.match(run.output.join(""), /AFTER-TIMEOUT/);
    assert.match(run.output.join(""), /Sections timed out: 1/);
});