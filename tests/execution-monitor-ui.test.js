const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createPollingController, describeFrame, formatDuration,
    POLL_INTERVAL_MS, DELAYED_THRESHOLD_MS, SILENCE_THRESHOLD_MS
} = require("../ui/execution-monitor");

function snapshot(overrides = {}) {
    return {
        runId: "run-1", mode: "agent", phase: "running",
        elapsedMs: 120000, inputState: "open",
        counts: {
            requested: 10, settled: 4, completed: 2,
            failed: 1, interrupted: 0, skipped: 1
        },
        section: {
            id: "agent-section-1", title: "Test section",
            implicit: false, timedOut: false,
            deadline: { finite: false, paused: false }
        },
        tool: {
            id: "agent-tool-5", ordinal: 5, name: "exec",
            preview: "Write-Output test",
            elapsedMs: 40000, silenceMs: 15000, hasOutput: true
        },
        ...overrides
    };
}

function fixture() {
    let time = 0;
    let nextTimer = 0;

    const timers = new Map();
    const frames = [];
    const requests = [];

    const controller = createPollingController({
        fetchSnapshot: () => new Promise((resolve, reject) => {
            requests.push({ resolve, reject });
        }),
        render: frame => frames.push(frame),
        now: () => time,
        schedule(callback, interval) {
            assert.equal(interval, POLL_INTERVAL_MS);

            const id = ++nextTimer;

            timers.set(id, callback);

            return id;
        },
        cancel: id => timers.delete(id)
    });

    return {
        controller, frames, requests, timers,
        frame: () => frames.at(-1),
        tick(ms = POLL_INTERVAL_MS) {
            time += ms;

            for (const callback of [...timers.values()]) callback();
        },
        async reply(index, response) {
            requests[index].resolve(response);
            await Promise.resolve();
            await Promise.resolve();
        },
        async reject(index) {
            requests[index].reject(new Error("Fixture request failed"));
            await Promise.resolve();
            await Promise.resolve();
        }
    };
}

test("Monitor starts polling immediately and duplicate starts are idempotent", () => {
    const f = fixture();

    assert.equal(f.requests.length, 0);
    assert.equal(f.timers.size, 0);

    f.controller.setRunning("agent");

    assert.equal(f.frame().status, "waiting");
    assert.equal(f.requests.length, 1);
    assert.equal(f.timers.size, 1);

    f.controller.setRunning("agent");

    assert.equal(f.requests.length, 1);
    assert.equal(f.timers.size, 1);
});

test("Monitor allows only one outstanding snapshot request", async () => {
    const f = fixture();

    f.controller.setRunning("agent");

    for (let i = 0; i < 20; i++) f.tick();

    assert.equal(f.requests.length, 1);

    await f.reply(0, { ok: true, snapshot: snapshot() });

    assert.equal(f.frame().status, "live");

    f.tick();

    assert.equal(f.requests.length, 2);
});

test("Delayed telemetry does not invent a silent operation", async () => {
    const f = fixture();

    f.controller.setRunning("agent");

    f.tick(DELAYED_THRESHOLD_MS - 1);

    assert.equal(f.frame().status, "waiting");

    f.tick(1);

    assert.equal(f.frame().status, "delayed");
    assert.equal(f.frame().snapshot, null);

    const view = describeFrame(f.frame());

    assert.match(view.warning, /activity is unknown/);
    assert.equal(view.details, null);
    assert.equal(view.progress, null);

    await f.reply(0, { ok: true, snapshot: snapshot() });

    assert.equal(f.frame().status, "live");
});

test("Stopping polling invalidates pending responses", async () => {
    const f = fixture();

    f.controller.setRunning("agent");
    f.controller.setRunning(null);

    assert.equal(f.timers.size, 0);
    assert.equal(f.frame().status, "idle");

    const count = f.frames.length;

    await f.reply(0, { ok: true, snapshot: snapshot() });

    assert.equal(f.frames.length, count);

    f.tick();

    assert.equal(f.requests.length, 1);
});

test("A restarted run cannot receive the previous run's response", async () => {
    const f = fixture();

    f.controller.setRunning("agent");
    f.controller.setRunning(null);
    f.controller.setRunning("agent");

    assert.equal(f.requests.length, 1);

    await f.reply(0, { ok: true, snapshot: snapshot({ runId: "old" }) });

    assert.equal(f.frame().status, "waiting");

    f.tick();

    assert.equal(f.requests.length, 2);

    await f.reply(1, { ok: true, snapshot: snapshot({ runId: "new" }) });

    assert.equal(f.frame().status, "live");
    assert.equal(f.frame().snapshot.runId, "new");
});

test("Changing execution mode invalidates a previous mode response", async () => {
    const f = fixture();

    f.controller.setRunning("agent");
    f.controller.setRunning("shell");

    await f.reply(0, { ok: true, snapshot: snapshot() });

    assert.equal(f.frame().mode, "shell");
    assert.equal(f.frame().status, "waiting");

    f.tick();

    await f.reply(1, {
        ok: true,
        snapshot: snapshot({ mode: "shell", runId: "shell-run" })
    });

    assert.equal(f.frame().status, "live");
    assert.equal(f.frame().snapshot.mode, "shell");
});

test("Hotfix does not start execution monitor polling", () => {
    const f = fixture();

    f.controller.setRunning("hotfix");

    assert.equal(f.requests.length, 0);
    assert.equal(f.timers.size, 0);

    f.controller.setRunning("agent");
    f.controller.setRunning("hotfix");

    assert.equal(f.timers.size, 0);
    assert.equal(f.frame().status, "idle");
});

test("IPC failure is recoverable on the next poll", async () => {
    const f = fixture();

    f.controller.setRunning("agent");

    await f.reject(0);

    assert.equal(f.frame().status, "unavailable");

    f.tick();

    await f.reply(1, { ok: false, error: "Rejected" });

    assert.equal(f.frame().status, "unavailable");

    f.tick();

    await f.reply(2, { ok: true, snapshot: snapshot() });

    assert.equal(f.frame().status, "live");
});

test("Null snapshots distinguish waiting from finishing", async () => {
    const f = fixture();

    f.controller.setRunning("agent");

    await f.reply(0, { ok: true, snapshot: null, finishing: false });

    assert.equal(f.frame().status, "waiting");

    f.tick();

    await f.reply(1, { ok: true, snapshot: null, finishing: true });

    assert.equal(f.frame().status, "finishing");
});

test("Unexpected execution mode and missing run identity are rejected", async () => {
    const f = fixture();

    f.controller.setRunning("agent");

    await f.reply(0, {
        ok: true, snapshot: snapshot({ mode: "shell" })
    });

    assert.equal(f.frame().status, "unavailable");

    f.tick();

    await f.reply(1, {
        ok: true, snapshot: snapshot({ runId: "" })
    });

    assert.equal(f.frame().status, "unavailable");
});

test("Duration formatting handles long executions", () => {
    assert.equal(formatDuration(0), "00:00");
    assert.equal(formatDuration(999), "00:00");
    assert.equal(formatDuration(65000), "01:05");
    assert.equal(formatDuration(3599999), "59:59");
    assert.equal(formatDuration(3600000), "1:00:00");
    assert.equal(formatDuration(90061000), "25:01:01");
    assert.equal(formatDuration(-100), "00:00");
    assert.equal(formatDuration(Infinity), "00:00");
});

test("Monitor progress represents settled operations, not successful operations", () => {
    const view = describeFrame({
        status: "live", snapshot: snapshot()
    });

    assert.equal(view.hidden, false);
    assert.equal(view.headline, "Tool 5/10 · exec");
    assert.equal(view.secondary, "Elapsed 02:00");
    assert.deepEqual(view.progress, { value: 4, max: 10 });
    assert.equal(view.details.settled, "4 / 10");
    assert.equal(view.details.runElapsed, "02:00");
    assert.equal(view.details.toolElapsed, "00:40");
    assert.equal(view.details.activity, "00:15");
    assert.equal(view.details.deadline, "Unlimited");
    assert.equal(view.details.input, "Open");
    assert.equal(view.details.section, "Test section");
    assert.equal(view.details.preview, "Write-Output test");
    assert.equal(view.details.outcomes,
        "2 successful · 1 failed · 0 interrupted · 1 skipped");
});

test("Prolonged silence is informational and depends on real tool activity", () => {
    const current = snapshot();

    current.tool.silenceMs = SILENCE_THRESHOLD_MS - 1;

    let view = describeFrame({ status: "live", snapshot: current });

    assert.equal(view.warning, "");

    current.tool.silenceMs++;

    view = describeFrame({ status: "live", snapshot: current });

    assert.equal(view.secondary, "Silent 00:30");
    assert.match(view.warning, /computing or waiting for input/);

    current.inputState = "unavailable";

    view = describeFrame({ status: "live", snapshot: current });

    assert.match(view.warning, /may still be working/);
    assert.doesNotMatch(view.warning, /waiting for input/);
});

test("A tool without output has an explicit initial activity label", () => {
    const current = snapshot();

    current.tool.hasOutput = false;
    current.tool.silenceMs = 10000;

    const view = describeFrame({ status: "live", snapshot: current });

    assert.equal(view.details.activity, "No output yet · 00:10");
});

test("Finite, paused and expired section deadlines are distinguished", () => {
    const current = snapshot();

    current.section.deadline = {
        finite: true, paused: false, remainingMs: 12000
    };

    const describe = () => describeFrame({
        status: "live", snapshot: current
    }).details.deadline;

    assert.equal(describe(), "00:12 remaining");

    current.section.deadline.paused = true;

    assert.equal(describe(), "Paused · 00:12 remaining");

    current.section.timedOut = true;

    assert.equal(describe(), "Timed out");
});

test("Cancellation state does not present prolonged silence as a new warning", () => {
    for (const phase of ["cancelling", "stopping"]) {
        const current = snapshot({ phase });

        current.tool.silenceMs = 90000;

        const view = describeFrame({ status: "live", snapshot: current });

        assert.equal(view.warning, "");
        assert.match(view.headline, /Cancelling|Stopping/);
    }
});

test("Shell presentation does not fabricate Agent sections or counters", () => {
    const current = snapshot({
        mode: "shell",
        counts: null,
        section: null,
        inputState: "closed",
        tool: {
            name: "shell", elapsedMs: 40000,
            silenceMs: 5000, hasOutput: true
        }
    });

    const view = describeFrame({ status: "live", snapshot: current });

    assert.equal(view.headline, "Shell execution");
    assert.equal(view.progress, null);
    assert.equal(view.details.section, "");
    assert.equal(view.details.deadline, "Not applicable");
    assert.equal(view.details.settled, "—");
    assert.equal(view.details.outcomes, "");
    assert.equal(view.details.input, "Closed");
});

test("Preparation and finishing remain visible without an active tool", () => {
    for (const phase of ["preparing", "finishing", "between-tools", "between-sections"]) {
        const current = snapshot({
            phase, tool: null, section: null, inputState: "unavailable"
        });

        const view = describeFrame({ status: "live", snapshot: current });

        assert.equal(view.hidden, false);
        assert.equal(view.warning, "");
        assert.equal(view.details.toolElapsed, "—");
        assert.equal(view.details.activity, "—");
    }
});

test("Idle monitor is hidden and does not display previous progress", () => {
    const view = describeFrame({ status: "idle", snapshot: null });

    assert.equal(view.hidden, true);
    assert.equal(view.progress, null);
    assert.equal(view.details, null);
});