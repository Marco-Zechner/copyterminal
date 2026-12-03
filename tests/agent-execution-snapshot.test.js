const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");

const processor = require("../agent/modules/text/processor");
const { success, failure } = require("../agent/tools/tool-result");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const options = { timeout: 10000 };

function deferred() {
    let resolve;

    const promise = new Promise(complete => { resolve = complete; });

    return { promise, resolve };
}

function snapshot() {
    const value = processor.getExecutionSnapshot();

    assert.ok(value, "Expected an active execution snapshot");

    return value;
}

async function until(predicate, message) {
    const deadline = Date.now() + 4000;

    while (!predicate()) {
        if (Date.now() >= deadline) assert.fail(message);
        await sleep(5);
    }
}

function fixture(t, {
    input = [
        { type: "section", args: { title: "First section", error: "continue-next-tool" } },
        { type: "exec", value: "first" },
        { type: "exec", value: "second" },
        { type: "section", args: { title: "Last section" } },
        { type: "echo", value: "last" }
    ],
    prepare = null,
    finish = null,
    nativeInteraction = false
} = {}) {
    const calls = [];
    const frames = [];
    const events = [];
    const exit = deferred();

    let completed = false;

    function runHeld(value, context) {
        const gate = deferred();
        const record = { value, context, release: gate.resolve };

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
        tools: {
            exec: { run: runHeld },
            pwsh: { run: ({ script }, context) => runHeld(script, context) },
            echo: { run: () => success() }
        },
        nativeInteraction,
        prepareGitTracking: prepare ? () => prepare.promise : undefined,
        getGitTracking: finish ? () => finish.promise : undefined,
        onInputReady(capability) {
            calls.at(-1).capability = capability;
            return {};
        },
        onOutput(text, metadata) {
            frames.push({ text, metadata });

            if (metadata?.event) {
                events.push({ ...metadata, snapshot: processor.getExecutionSnapshot() });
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

    return { calls, frames, events, done: exit.promise };
}

test("No execution snapshot exists outside an accepted run", () => {
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Snapshot reports preparation before the first section starts", options, async t => {
    const prepare = deferred();
    const f = fixture(t, { prepare });

    const current = snapshot();

    assert.equal(current.mode, "agent");
    assert.equal(current.phase, "preparing");
    assert.equal(current.counts.requested, 3);
    assert.equal(current.counts.started, 0);
    assert.equal(current.counts.settled, 0);
    assert.equal(current.section, null);
    assert.equal(current.tool, null);
    assert.equal(typeof current.runId, "string");

    prepare.resolve();

    await until(() => f.calls.length === 1, "First tool did not start");

    assert.equal(snapshot().runId, current.runId);
    assert.equal(snapshot().phase, "running");

    processor.stop();
    f.calls[0].release(failure("Stopped"));

    assert.equal((await f.done).signal, "stopped");
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Snapshot preserves operation identity and tracks exact outcomes", options, async t => {
    const f = fixture(t);

    const first = snapshot();

    assert.equal(first.tool.id, "agent-tool-1");
    assert.equal(first.tool.name, "exec");
    assert.equal(first.tool.ordinal, 1);
    assert.equal(first.tool.preview, "first");
    assert.equal(first.section.id, "agent-section-1");
    assert.equal(first.section.title, "First section");
    assert.equal(first.section.errorPolicy, "continue-next-tool");
    assert.equal(first.section.deadline.finite, false);
    assert.equal(first.section.deadline.remainingMs, null);
    assert.equal(first.counts.requested, 3);
    assert.equal(first.counts.started, 1);
    assert.equal(first.counts.returned, 0);
    assert.equal(first.counts.settled, 0);

    f.calls[0].release(success());

    await until(() => f.calls.length === 2, "Second tool did not start");

    const second = snapshot();

    assert.equal(second.runId, first.runId);
    assert.equal(second.tool.id, "agent-tool-2");
    assert.equal(second.tool.ordinal, 2);
    assert.equal(second.counts.completed, 1);
    assert.equal(second.counts.returned, 1);
    assert.equal(second.counts.settled, 1);
    assert.equal(second.counts.failed, 0);
    assert.ok(second.elapsedMs >= first.elapsedMs);

    f.calls[1].release(failure("Intentional test failure"));

    assert.equal((await f.done).code, 1);

    const ends = f.events.filter(event => event.event === "tool-end");

    assert.deepEqual(ends.map(event => event.status), ["done", "failed", "done"]);
    assert.equal(ends[1].snapshot.counts.failed, 1);
    assert.equal(ends[1].snapshot.tool, null);
    assert.equal(ends[2].snapshot.counts.completed, 2);
    assert.equal(ends[2].snapshot.counts.settled, 3);
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Snapshot activity is measured before output budgeting", options, async t => {
    const f = fixture(t, {
        input: [
            { type: "section", args: { maxOutputChars: "0" } },
            { type: "exec", value: "silent tool" }
        ]
    });

    const context = f.calls[0].context;

    assert.equal(snapshot().tool.hasOutput, false);

    await sleep(20);

    const silent = snapshot().tool;

    assert.ok(silent.silenceMs >= 10);
    assert.equal(silent.hasOutput, false);

    context.onOutput("[Tool header]\r\n", { kind: "structural" });
    context.onOutput("diagnostic", { stream: "diagnostic" });
    context.onOutput("", { stream: "ui", event: "test-event" });
    context.onOutput("submitted input", { inputSubmission: true });
    context.onOutput("[Process warning]", { processLifecycleWarning: true });

    assert.equal(snapshot().tool.hasOutput, false);
    assert.ok(snapshot().tool.silenceMs >= silent.silenceMs);

    context.onOutput("ACTUAL-CONTENT\n", { stream: "stdout" });

    const active = snapshot().tool;

    assert.equal(active.hasOutput, true);
    assert.ok(active.silenceMs <= active.elapsedMs);

    await sleep(20);

    const before = snapshot().tool.silenceMs;

    context.onOutput("MORE-CONTENT\n", { stream: "stderr" });

    assert.ok(snapshot().tool.silenceMs < before);

    f.calls[0].release(success());

    assert.equal((await f.done).code, 0);

    const raw = f.frames.filter(frame => !frame.metadata?.event &&
        frame.metadata?.stream !== "diagnostic").map(frame => frame.text).join("");

    const processed = f.frames.filter(frame => !frame.metadata?.event &&
        frame.metadata?.stream !== "diagnostic")
        .map(frame => frame.metadata?.processedText ?? frame.text).join("");

    assert.match(raw, /ACTUAL-CONTENT/);
    assert.doesNotMatch(processed, /ACTUAL-CONTENT/);
});

test("Each tool starts with independent activity and timing", options, async t => {
    const f = fixture(t);

    f.calls[0].context.onOutput("first output\n", { stream: "stdout" });

    assert.equal(snapshot().tool.hasOutput, true);

    f.calls[0].release(success());

    await until(() => f.calls.length === 2, "Second tool did not start");

    const second = snapshot();

    assert.equal(second.tool.ordinal, 2);
    assert.equal(second.tool.hasOutput, false);

    // A stale callback from the previous tool cannot reset activity.
    f.calls[0].context.onOutput("late output\n", { stream: "stdout" });

    assert.equal(snapshot().tool.hasOutput, false);

    f.calls[1].release(success());

    assert.equal((await f.done).code, 0);
});

test("Finite and paused deadlines are reflected without adjusting the clock", options, async t => {
    const f = fixture(t, {
        input: [
            { type: "section", args: { title: "Timed", timeout: "5000" } },
            { type: "pwsh", value: "interactive" }
        ],
        nativeInteraction: true
    });

    const capability = f.calls[0].capability;
    const initial = snapshot().section.deadline;

    assert.equal(initial.finite, true);
    assert.equal(initial.paused, false);
    assert.ok(initial.remainingMs <= 5000);

    const result = capability.pauseDeadline();

    assert.equal(result.ok, true);

    const paused = snapshot().section.deadline;

    assert.equal(paused.paused, true);

    await sleep(30);

    const later = snapshot().section.deadline;

    assert.equal(later.paused, true);
    assert.ok(Math.abs(later.remainingMs - paused.remainingMs) < 5);
    assert.ok(later.pauseRemainingMs < paused.pauseRemainingMs);

    assert.equal(capability.resumeDeadline().ok, true);
    assert.equal(snapshot().section.deadline.paused, false);

    f.calls[0].release(success());

    assert.equal((await f.done).code, 0);
});

test("Local tool termination remains visible until settlement", options, async t => {
    const f = fixture(t, {
        input: [{ type: "pwsh", value: "interactive" }],
        nativeInteraction: true
    });

    assert.equal(f.calls[0].capability.terminate().ok, true);

    const current = snapshot();

    assert.equal(current.phase, "cancelling");
    assert.equal(current.tool.terminationRequested, true);
    assert.equal(current.counts.settled, 0);

    f.calls[0].release(failure("Terminated"));

    assert.equal((await f.done).code, 1);
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Stop leaves the active operation visible until cancellation settles", options, async t => {
    const f = fixture(t);

    const first = snapshot();

    assert.equal(processor.stop().ok, true);

    const stopping = snapshot();

    assert.equal(stopping.runId, first.runId);
    assert.equal(stopping.tool.id, first.tool.id);
    assert.equal(stopping.phase, "stopping");
    assert.equal(stopping.counts.interrupted, 0);
    assert.equal(f.calls[0].context.signal.aborted, true);

    f.calls[0].release(failure("Cancelled"));

    assert.equal((await f.done).signal, "stopped");

    const ends = f.events.filter(event => event.event === "tool-end");

    assert.deepEqual(ends.map(event => event.status), ["interrupted", "skipped", "skipped"]);
    assert.equal(ends.at(-1).snapshot.counts.interrupted, 1);
    assert.equal(ends.at(-1).snapshot.counts.skipped, 2);
    assert.equal(ends.at(-1).snapshot.counts.settled, 3);
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Finishing telemetry retains final counts until the exit callback", options, async t => {
    const finish = deferred();
    const f = fixture(t, {
        input: [{ type: "exec", value: "only tool" }],
        finish
    });

    f.calls[0].release(success());

    await until(() => processor.getExecutionSnapshot()?.phase === "finishing",
        "Run did not reach finishing state");

    const current = snapshot();

    assert.equal(current.tool, null);
    assert.equal(current.section, null);
    assert.equal(current.counts.completed, 1);
    assert.equal(current.counts.settled, 1);

    finish.resolve(null);

    assert.equal((await f.done).code, 0);
    assert.equal(processor.getExecutionSnapshot(), null);
});

test("Snapshots are detached and each accepted run has a distinct identity", options, async t => {
    const first = fixture(t, {
        input: [{ type: "exec", value: "first" }]
    });

    const captured = snapshot();
    const runId = captured.runId;

    captured.tool.id = "modified";
    captured.counts.started = 999;
    captured.section.deadline.paused = true;

    const current = snapshot();

    assert.equal(current.tool.id, "agent-tool-1");
    assert.equal(current.counts.started, 1);
    assert.equal(current.section.deadline.paused, false);

    first.calls[0].release(success());

    assert.equal((await first.done).code, 0);

    const second = fixture(t, {
        input: [{ type: "exec", value: "second" }]
    });

    assert.notEqual(snapshot().runId, runId);
    assert.equal(snapshot().tool.id, "agent-tool-1");

    second.calls[0].release(success());

    assert.equal((await second.done).code, 0);
});

test("Tool previews are bounded without changing executed arguments", options, async t => {
    const command = "Write-Output " + "x".repeat(1000);
    const f = fixture(t, {
        input: [{ type: "exec", value: command }]
    });

    assert.equal(f.calls[0].value, command);
    assert.equal(snapshot().tool.preview.length, 161);
    assert.ok(snapshot().tool.preview.endsWith("…"));

    f.calls[0].release(success());

    assert.equal((await f.done).code, 0);
});