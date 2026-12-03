const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const processor = require("../agent/modules/text/processor");
const agent = require("../agent");
const { success, failure } = require("../agent/tools/tool-result");

const options = { timeout: 15000 };

function deferred() {
    let resolve;
    let reject;

    const promise = new Promise((complete, fail) => {
        resolve = complete;
        reject = fail;
    });

    return { promise, resolve, reject };
}

function snapshot() {
    const current = processor.getExecutionSnapshot();

    assert.ok(current, "Expected an active Agent execution.");

    return current;
}

function request(action, current = snapshot(), overrides = {}) {
    return {
        action, runId: current.runId,
        sectionId: current.section?.id,
        toolId: current.tool?.id,
        ...overrides
    };
}

async function until(predicate, message, timeout = 5000) {
    const deadline = performance.now() + timeout;

    while (!predicate()) {
        if (performance.now() >= deadline) assert.fail(message);

        await sleep(5);
    }
}

const section = (args = {}) => ({ type: "section", args });
const exec = value => ({ type: "exec", value });
const echo = value => ({ type: "echo", value });
const guard = type => ({ type, args: { path: os.tmpdir() } });

function fixture(t, {
    input = [
        section({ title: "First section", error: "stop" }),
        exec("first"), exec("second"),
        section({ title: "Next section" }), echo("last")
    ],
    nativeInteraction = false,
    holdGuards = false,
    prepare = null,
    finish = null
} = {}) {
    const calls = [];
    const executed = [];
    const frames = [];
    const events = [];
    const exit = deferred();

    let completed = false;

    function hold(value, context, name = "exec") {
        const gate = deferred();
        const record = {
            name, value, context,
            release: gate.resolve,
            reject: gate.reject
        };

        executed.push(name);
        calls.push(record);

        if (context.nativeInteraction) {
            record.interaction = context.onInputReady({
                send: async () => ({ ok: true }),
                end: async () => ({ ok: true }),
                terminate: () => ({ ok: true })
            });
        }

        return gate.promise;
    }

    const started = processor.run({
        input, cwd: os.tmpdir(),
        nativeInteraction,
        tools: {
            exec: ( { run: hold } ),
            pwsh: {
                run: ({ script }, context) => hold(script, context, "pwsh")
            },
            echo: {
                run(value) {
                    executed.push(`echo:${value}`);
                    return success(value);
                }
            },
            "verify-root": {
                run(args, context) {
                    if (holdGuards) return hold(args, context, "verify-root");

                    executed.push("verify-root");
                    return success();
                }
            },
            "switch-root": {
                run(args, context) {
                    return hold(args, context, "switch-root");
                }
            }
        },
        prepareGitTracking: prepare ? () => prepare.promise : undefined,
        getGitTracking: finish ? () => finish.promise : undefined,
        onInputReady(capability) {
            calls.at(-1).capability = capability;
            return {};
        },
        onOutput(text, metadata) {
            frames.push({ text, metadata });

            if (metadata?.event) {
                events.push({
                    ...metadata,
                    snapshot: processor.getExecutionSnapshot()
                });
            }
        },
        onExit(result) {
            completed = true;
            exit.resolve(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    t.after(async () => {
        if (!completed) {
            processor.stop();
            prepare?.resolve();
            finish?.resolve(null);

            for (const call of calls) call.release(failure("Test cleanup"));
        }

        await exit.promise;
    });

    return {
        calls, executed, events, frames, done: exit.promise,
        text: () => frames.map(frame => frame.text).join(""),
        ends: () => events.filter(event => event.event === "tool-end"),
        sectionEnds: () => events.filter(event => event.event === "section-end")
    };
}

test("Skip is exposed through the public Agent API and rejects idle requests", () => {
    assert.equal(agent.requestSkip, processor.requestSkip);

    assert.equal(processor.requestSkip({
        action: "tool", runId: "old", sectionId: "old", toolId: "old"
    }).ok, false);
});

test("Skip tool overrides every ordinary section error policy", options, async t => {
    for (const error of ["stop", "skip-section", "continue-next-tool"]) {
        const f = fixture(t, {
            input: [
                section({ error }),
                exec("first"), exec("second"),
                section(), echo("last")
            ]
        });

        const first = snapshot();

        assert.deepEqual(first.skip, { tool: true, section: true });

        assert.equal(processor.requestSkip(request("tool", first)).ok, true);
        assert.equal(f.calls[0].context.signal.aborted, true);
        assert.match(f.calls[0].context.signal.reason.message, /Tool skipped by user/);

        const cancelling = snapshot();

        assert.equal(cancelling.phase, "cancelling");
        assert.equal(cancelling.tool.id, first.tool.id);
        assert.equal(cancelling.tool.skipRequested, "tool");
        assert.equal(cancelling.counts.settled, 0);
        assert.deepEqual(cancelling.skip, { tool: false, section: false });

        await sleep(20);

        assert.equal(f.calls.length, 1, "Next tool started before settlement");

        // A successful result arriving after cancellation must not
        // reclassify the interrupted tool as successful.
        f.calls[0].release(success());

        await until(() => f.calls.length === 2, "Skip did not continue to next tool");

        const second = snapshot();

        assert.equal(second.tool.ordinal, 2);
        assert.equal(second.counts.interrupted, 1);
        assert.equal(second.counts.completed, 0);
        assert.equal(second.counts.failed, 0);
        assert.deepEqual(second.skip, { tool: true, section: true });

        f.calls[1].release(success());

        assert.deepEqual(await f.done, { code: 1, signal: null });

        assert.deepEqual(f.ends().map(event => event.status),
            ["interrupted", "done", "done"]);

        assert.deepEqual(f.sectionEnds().map(event => event.status),
            ["failed", "done"]);

        assert.match(f.text(), /Tool skipped by user/);
        assert.doesNotMatch(f.text(), /\[Error policy\]/);

        assert.equal(f.ends().at(-1).snapshot.counts.settled, 3);
    }
});

test("Skip section interrupts the active tool and skips pending operations", options, async t => {
    const f = fixture(t, {
        input: [
            section({ error: "stop" }),
            exec("first"),
            { type: "unknown", value: "UNEXECUTED UNKNOWN CONTENT" },
            exec("must-not-run"), echo("must-not-run"),
            section({ title: "Recovery" }), exec("recovery"), echo("last")
        ]
    });

    assert.equal(processor.requestSkip(request("section")).ok, true);

    await sleep(20);

    assert.equal(f.calls.length, 1);

    f.calls[0].release(failure("Cancelled process"));

    await until(() => f.calls.length === 2, "Next section did not start");

    assert.equal(f.calls[1].value, "recovery");

    const recovery = snapshot();

    assert.equal(recovery.section.title, "Recovery");
    assert.equal(recovery.tool.ordinal, 4);
    assert.equal(recovery.counts.interrupted, 1);
    assert.equal(recovery.counts.skipped, 2);
    assert.equal(recovery.counts.settled, 3);
    assert.equal(recovery.counts.failed, 0);

    f.calls[1].release(success());

    assert.deepEqual(await f.done, { code: 1, signal: null });

    assert.deepEqual(f.ends().map(event => event.status),
        ["interrupted", "skipped", "skipped", "done", "done"]);

    assert.deepEqual(f.sectionEnds().map(event => event.status),
        ["interrupted", "done"]);

    assert.doesNotMatch(f.text(), /UNEXECUTED UNKNOWN CONTENT/);
    assert.doesNotMatch(f.text(), /Cancelled process/);
    assert.match(f.text(), /\[User skip\]/);
    assert.match(f.text(), /Unknown content blocks: 0/);
});

test("Skip section works under all ordinary section error policies", options, async t => {
    for (const error of ["stop", "skip-section", "continue-next-tool"]) {
        const f = fixture(t, {
            input: [
                section({ error }), exec("first"), echo("skipped"),
                section(), echo("recovery")
            ]
        });

        assert.equal(processor.requestSkip(request("section")).ok, true);

        f.calls[0].release(success());

        assert.equal((await f.done).code, 1);
        assert.deepEqual(f.executed, ["exec", "echo:recovery"]);
        assert.deepEqual(f.ends().map(event => event.status),
            ["interrupted", "skipped", "done"]);
    }
});

test("Malformed or mismatched identities cannot cancel a tool", options, async t => {
    const f = fixture(t);
    const current = snapshot();

    for (const invalid of [
        null, [], {}, "tool",
        request("invalid", current),
        request("tool", current, { runId: "old-run" }),
        request("tool", current, { sectionId: "old-section" }),
        request("tool", current, { toolId: "old-tool" }),
        request("tool", current, { toolId: undefined })
    ]) {
        assert.equal(processor.requestSkip(invalid).ok, false);
    }

    assert.equal(f.calls[0].context.signal.aborted, false);
    assert.deepEqual(snapshot().skip, { tool: true, section: true });

    f.calls[0].release(success());

    await until(() => f.calls.length === 2, "Second tool did not start");

    f.calls[1].release(success());

    assert.equal((await f.done).code, 0);
});

test("Repeated requests and stale tool identities cannot skip the next tool", options, async t => {
    const f = fixture(t);
    const first = snapshot();
    const skipFirst = request("tool", first);

    assert.equal(processor.requestSkip(skipFirst).ok, true);
    assert.equal(processor.requestSkip(skipFirst).ok, false);
    assert.equal(processor.requestSkip(request("section", first)).ok, false);

    f.calls[0].release(success());

    await until(() => f.calls.length === 2, "Second tool did not start");

    assert.equal(processor.requestSkip(skipFirst).ok, false);
    assert.equal(f.calls[1].context.signal.aborted, false);

    f.calls[1].release(success());

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.ends().map(event => event.status),
        ["interrupted", "done", "done"]);
});

test("A previous run's request cannot cancel an identically numbered tool", options, async t => {
    const first = fixture(t, { input: [exec("first run")] });
    const oldRequest = request("tool");

    first.calls[0].release(success());

    assert.equal((await first.done).code, 0);

    const second = fixture(t, { input: [exec("second run")] });

    assert.equal(snapshot().tool.id, oldRequest.toolId);
    assert.notEqual(snapshot().runId, oldRequest.runId);

    assert.equal(processor.requestSkip(oldRequest).ok, false);
    assert.equal(second.calls[0].context.signal.aborted, false);

    second.calls[0].release(success());

    assert.equal((await second.done).code, 0);
});

test("Active root guards cannot be skipped", options, async t => {
    for (const name of ["verify-root", "switch-root"]) {
        const f = fixture(t, {
            input: [guard(name), echo("must-not-run")],
            holdGuards: true
        });

        assert.equal(snapshot().tool.name, name);
        assert.deepEqual(snapshot().skip, { tool: false, section: false });

        for (const action of ["tool", "section"]) {
            const result = processor.requestSkip(request(action));

            assert.equal(result.ok, false);
            assert.match(result.error, /Root guards cannot be skipped/);
        }

        assert.equal(f.calls[0].context.signal.aborted, false);

        f.calls[0].release(failure("Root guard failure"));

        assert.equal((await f.done).code, 1);
        assert.deepEqual(f.ends().map(event => event.status),
            ["failed", "skipped"]);
    }
});

test("A pending root guard blocks Skip section but permits Skip tool", options, async t => {
    const f = fixture(t, {
        input: [
            section(), exec("first"), guard("verify-root"), echo("last")
        ]
    });

    assert.deepEqual(snapshot().skip, { tool: true, section: false });

    const rejected = processor.requestSkip(request("section"));

    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /unexecuted root guard/);
    assert.equal(f.calls[0].context.signal.aborted, false);

    assert.equal(processor.requestSkip(request("tool")).ok, true);

    f.calls[0].release(success());

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.executed, ["exec", "verify-root", "echo:last"]);
    assert.deepEqual(f.ends().map(event => event.status),
        ["interrupted", "done", "done"]);
});

test("Skip section preserves root guards in later sections", options, async t => {
    const f = fixture(t, {
        input: [
            section(), exec("first"), echo("skipped"),
            section(), guard("verify-root"), echo("last")
        ]
    });

    assert.deepEqual(snapshot().skip, { tool: true, section: true });

    assert.equal(processor.requestSkip(request("section")).ok, true);

    f.calls[0].release(success());

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.executed, ["exec", "verify-root", "echo:last"]);
});

test("Stop takes precedence over an accepted skip request", options, async t => {
    for (const action of ["tool", "section"]) {
        const f = fixture(t);

        assert.equal(processor.requestSkip(request(action)).ok, true);
        assert.equal(processor.stop().ok, true);
        assert.equal(snapshot().phase, "stopping");
        assert.deepEqual(snapshot().skip, { tool: false, section: false });

        f.calls[0].release(success());

        assert.deepEqual(await f.done, { code: null, signal: "stopped" });

        assert.deepEqual(f.ends().map(event => event.status),
            ["interrupted", "skipped", "skipped"]);

        assert.equal(f.calls.length, 1);
        assert.match(f.ends()[0].error, /Execution stopped/);
        assert.doesNotMatch(f.text(), /\[User skip\]/);
    }
});

test("Section deadline takes precedence if skip cancellation has not settled", options, async t => {
    const f = fixture(t, {
        input: [
            section({ timeout: "500", error: "stop" }),
            exec("first"), echo("must-not-run"),
            section(), echo("must-not-run")
        ]
    });

    assert.equal(processor.requestSkip(request("tool")).ok, true);

    await until(() => snapshot().section.timedOut,
        "Deadline did not expire while cancellation was settling");

    assert.equal(f.calls.length, 1);

    f.calls[0].release(failure("Cancelled"));

    assert.deepEqual(await f.done, { code: null, signal: "timeout" });
    assert.match(f.ends()[0].error, /Section deadline exceeded/);

    assert.deepEqual(f.ends().map(event => event.status),
        ["interrupted", "skipped", "skipped"]);
});

test("Skip resumes a paused deadline before cancellation settles", options, async t => {
    const f = fixture(t, {
        input: [
            section({ timeout: "5000" }),
            { type: "pwsh", value: "interactive" },
            exec("next")
        ],
        nativeInteraction: true
    });

    const capability = f.calls[0].capability;

    assert.equal(capability.pauseDeadline().ok, true);
    assert.equal(snapshot().section.deadline.paused, true);

    assert.equal(processor.requestSkip(request("tool")).ok, true);
    assert.equal(snapshot().section.deadline.paused, false);

    const input = await capability.send("late input");

    assert.equal(input.ok, false);
    assert.equal(capability.pauseDeadline().ok, false);

    f.calls[0].release(failure("Cancelled"));

    await until(() => f.calls.length === 2, "Next tool did not start");

    assert.equal(snapshot().section.deadline.paused, false);

    f.calls[1].release(success());

    assert.equal((await f.done).code, 1);
});

test("Existing local termination cannot be converted into a skip", options, async t => {
    const f = fixture(t, {
        input: [
            section({ error: "stop" }),
            { type: "pwsh", value: "interactive" },
            echo("must-not-run")
        ],
        nativeInteraction: true
    });

    assert.equal(f.calls[0].capability.terminate().ok, true);
    assert.deepEqual(snapshot().skip, { tool: false, section: false });
    assert.equal(processor.requestSkip(request("tool")).ok, false);
    assert.equal(processor.requestSkip(request("section")).ok, false);

    f.calls[0].release(failure("Terminated"));

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.ends().map(event => event.status),
        ["interrupted", "skipped"]);

    assert.match(f.ends()[0].error, /Interactive tool terminated/);
});

test("Skipped tools suppress late content but retain lifecycle warnings", options, async t => {
    const f = fixture(t, { input: [exec("first"), echo("last")] });
    const context = f.calls[0].context;

    context.onOutput("EARLY-OUTPUT\n", { stream: "stdout" });

    assert.equal(processor.requestSkip(request("tool")).ok, true);

    context.onOutput("LATE-CONTENT\n", { stream: "stdout" });
    context.onOutput("CANCELLATION-WARNING\n", {
        stream: "agent",
        kind: "structural",
        processLifecycleWarning: true
    });

    f.calls[0].release(success("LATE-RETURNED-OUTPUT"));

    assert.equal((await f.done).code, 1);

    assert.match(f.text(), /EARLY-OUTPUT/);
    assert.match(f.text(), /CANCELLATION-WARNING/);
    assert.doesNotMatch(f.text(), /LATE-CONTENT|LATE-RETURNED-OUTPUT/);
});

test("A thrown cancellation remains an interruption rather than a failure", options, async t => {
    const f = fixture(t, { input: [exec("first"), echo("last")] });

    assert.equal(processor.requestSkip(request("tool")).ok, true);

    f.calls[0].reject(new Error("Cancellation exception"));

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.ends().map(event => event.status), ["interrupted", "done"]);
    assert.equal(f.ends()[0].snapshot.counts.failed, 0);
    assert.doesNotMatch(f.text(), /Cancellation exception/);
});

test("Skip is unavailable during preparation and finishing", options, async t => {
    const prepare = deferred();
    const finish = deferred();
    const f = fixture(t, {
        input: [exec("only tool")],
        prepare, finish
    });

    assert.equal(snapshot().phase, "preparing");
    assert.deepEqual(snapshot().skip, { tool: false, section: false });
    assert.equal(processor.requestSkip(request("tool")).ok, false);

    prepare.resolve();

    await until(() => f.calls.length === 1, "Tool did not start");

    const oldRequest = request("tool");

    f.calls[0].release(success());

    await until(() => snapshot().phase === "finishing", "Run did not reach finishing");

    assert.deepEqual(snapshot().skip, { tool: false, section: false });
    assert.equal(processor.requestSkip(oldRequest).ok, false);

    finish.resolve(null);

    assert.equal((await f.done).code, 0);
});