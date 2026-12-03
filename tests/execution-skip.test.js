const test = require("node:test");
const assert = require("node:assert/strict");

const { requestExecutionSkip, getInputState } = require("../execution-monitor");
const { createSkipController } = require("../ui/execution-skip");
const { describeFrame } = require("../ui/execution-monitor");

function frame(overrides = {}) {
    return {
        status: "live", mode: "agent",
        snapshot: {
            mode: "agent", runId: "run-1", phase: "running",
            nativeInteraction: true, elapsedMs: 2000, inputState: "open",
            section: { id: "agent-section-1", title: "Test" },
            tool: {
                id: "agent-tool-2", ordinal: 2, name: "exec",
                silenceMs: 1000, elapsedMs: 1000
            },
            skip: { tool: true, section: true },
            ...overrides
        }
    };
}

function fixture() {
    const requests = [];
    const views = [];

    const controller = createSkipController({
        send: request => new Promise((resolve, reject) => {
            requests.push({ request, resolve, reject });
        }),
        render: view => views.push(view)
    });

    return {
        controller, requests, views,
        view: () => views.at(-1),
        update: value => controller.update(value)
    };
}

function ipcFixture() {
    const owner = {};
    const calls = [];
    const result = { ok: false, error: "Scheduler rejection" };

    const context = {
        sender: owner, activeSender: owner,
        activeMode: "agent", finishingRun: false, closing: false,
        request: {
            action: "tool", runId: "run-1",
            sectionId: "agent-section-1", toolId: "agent-tool-2"
        },
        modules: {
            agent: {
                requestSkip(request) {
                    calls.push(request);
                    return result;
                }
            }
        }
    };

    return {
        context, calls, result,
        request: overrides => requestExecutionSkip({ ...context, ...overrides })
    };
}

test("Skip IPC rejects idle, Shell and Hotfix execution", () => {
    const f = ipcFixture();

    for (const activeMode of [null, "shell", "hotfix"]) {
        assert.equal(f.request({ activeMode }).ok, false);
    }

    assert.equal(f.calls.length, 0);
});

test("Skip IPC rejects unrelated senders", () => {
    const f = ipcFixture();

    const result = f.request({ sender: {} });

    assert.equal(result.ok, false);
    assert.match(result.error, /does not own/);
    assert.equal(f.calls.length, 0);
});

test("Skip IPC rejects finalizing runs and application shutdown", () => {
    const f = ipcFixture();

    assert.equal(f.request({ finishingRun: true }).ok, false);
    assert.equal(f.request({ closing: true }).ok, false);
    assert.equal(f.calls.length, 0);
});

test("Skip IPC delegates exact requests and preserves scheduler outcomes", () => {
    const f = ipcFixture();

    assert.equal(f.request(), f.result);
    assert.deepEqual(f.calls, [f.context.request]);

    // Shape validation belongs to the authoritative scheduler.
    assert.equal(f.request({ request: null }), f.result);
    assert.equal(f.calls[1], null);
});

test("Input is not described as open while cancellation is underway", () => {
    const snapshot = frame().snapshot;
    const input = {
        toolName: "exec", toolId: snapshot.tool.id,
        sectionId: snapshot.section.id,
        active: true, inputOpen: true, terminationRequested: false
    };

    assert.equal(getInputState(snapshot, input), "open");

    for (const phase of ["cancelling", "stopping"]) {
        assert.equal(getInputState({ ...snapshot, phase }, input), "closed");
    }

    assert.equal(getInputState({
        ...snapshot, tool: { ...snapshot.tool, skipRequested: "tool" }
    }, input), "closed");
});

test("Skip controls are hidden for idle, Shell and Hotfix", async () => {
    const f = fixture();

    for (const mode of [null, "shell", "hotfix"]) {
        f.update({ status: mode ? "waiting" : "idle", mode, snapshot: null });

        assert.equal(f.view().hidden, true);
        assert.equal(f.view().toolEnabled, false);
        assert.equal(f.view().sectionEnabled, false);
        assert.equal(await f.controller.request("tool"), false);
    }

    assert.equal(f.requests.length, 0);
});

test("Skip controls respect the backend's individual availability flags", () => {
    const f = fixture();

    for (const skip of [
        { tool: true, section: true },
        { tool: true, section: false },
        { tool: false, section: false }
    ]) {
        f.update(frame({ skip }));

        assert.equal(f.view().hidden, false);
        assert.equal(f.view().toolEnabled, skip.tool);
        assert.equal(f.view().sectionEnabled, skip.section);
    }
});

test("Skip controls require a live active Agent operation", async () => {
    const f = fixture();

    for (const phase of [
        "preparing", "between-tools", "between-sections", "cancelling", "stopping", "finishing"
    ]) {
        f.update(frame({ phase }));

        assert.equal(f.view().toolEnabled, false);
        assert.equal(f.view().sectionEnabled, false);
    }

    for (const overrides of [
        { tool: null },
        { section: null },
        { runId: "" },
        { tool: { ...frame().snapshot.tool, id: "" } },
        { section: { ...frame().snapshot.section, id: "" } }
    ]) {
        f.update(frame(overrides));

        assert.equal(f.view().toolEnabled, false);
        assert.equal(f.view().sectionEnabled, false);
        assert.equal(await f.controller.request("tool"), false);
        assert.equal(await f.controller.request("section"), false);
    }

    for (const status of ["waiting", "delayed", "unavailable", "finishing"]) {
        f.update({ status, mode: "agent", snapshot: null });

        assert.equal(f.view().hidden, false);
        assert.equal(f.view().toolEnabled, false);
        assert.equal(f.view().sectionEnabled, false);
    }

    assert.equal(f.requests.length, 0);
});

test("Skip sends the exact visible run, section and tool identity", async () => {
    const f = fixture();

    f.update(frame());

    const pending = f.controller.request("section");

    assert.deepEqual(f.requests[0].request, {
        action: "section", runId: "run-1",
        sectionId: "agent-section-1", toolId: "agent-tool-2"
    });

    assert.equal(f.view().toolEnabled, false);
    assert.equal(f.view().sectionEnabled, false);
    assert.match(f.view().message, /Requesting cancellation/);

    f.requests[0].resolve({ ok: true });

    assert.equal(await pending, true);
    assert.match(f.view().message, /awaiting settlement/);
});

test("Duplicate and conflicting skip requests are blocked immediately", async () => {
    const f = fixture();

    f.update(frame());

    const pending = f.controller.request("tool");

    assert.equal(await f.controller.request("tool"), false);
    assert.equal(await f.controller.request("section"), false);
    assert.equal(f.requests.length, 1);

    // Polling may still return the pre-cancellation snapshot.
    f.update(frame());

    assert.equal(f.view().toolEnabled, false);

    f.requests[0].resolve({ ok: true });

    assert.equal(await pending, true);

    f.update(frame());

    assert.equal(await f.controller.request("section"), false);
    assert.equal(f.requests.length, 1);
});

test("Accepted skip remains locked across temporary telemetry loss", async () => {
    const f = fixture();

    f.update(frame());

    const pending = f.controller.request("tool");

    f.requests[0].resolve({ ok: true });

    await pending;

    f.update({ status: "delayed", mode: "agent", snapshot: null });
    f.update(frame());

    assert.equal(f.view().toolEnabled, false);
    assert.equal(f.view().sectionEnabled, false);

    f.update(frame({
        tool: { ...frame().snapshot.tool, id: "agent-tool-3", ordinal: 3 }
    }));

    assert.equal(f.view().toolEnabled, true);
    assert.equal(f.view().sectionEnabled, true);
    assert.equal(f.view().message, "");
});

test("A rejected skip request reports its error and permits retry", async () => {
    const f = fixture();

    f.update(frame());

    const first = f.controller.request("tool");

    f.requests[0].resolve({ ok: false, error: "Operation changed." });

    assert.equal(await first, false);
    assert.equal(f.view().error, true);
    assert.equal(f.view().message, "Operation changed.");
    assert.equal(f.view().toolEnabled, true);

    const retry = f.controller.request("tool");

    assert.equal(f.view().error, false);
    assert.equal(f.requests.length, 2);

    f.requests[1].resolve({ ok: true });

    assert.equal(await retry, true);
});

test("Thrown IPC errors are displayed without leaving controls permanently locked", async () => {
    const f = fixture();

    f.update(frame());

    const pending = f.controller.request("tool");

    f.requests[0].reject(new Error("IPC failed"));

    assert.equal(await pending, false);
    assert.equal(f.view().error, true);
    assert.equal(f.view().message, "IPC failed");
    assert.equal(f.view().sectionEnabled, true);
});

test("A late rejection cannot affect a subsequent tool", async () => {
    const f = fixture();

    f.update(frame());

    const old = f.controller.request("tool");

    f.update(frame({
        tool: { ...frame().snapshot.tool, id: "agent-tool-3", ordinal: 3 }
    }));

    const next = f.controller.request("section");

    f.requests[0].resolve({ ok: false, error: "OLD ERROR" });

    assert.equal(await old, false);
    assert.equal(f.view().error, false);
    assert.equal(f.view().toolEnabled, false);
    assert.doesNotMatch(f.view().message, /OLD ERROR/);

    f.requests[1].resolve({ ok: true });

    assert.equal(await next, true);
    assert.match(f.view().message, /awaiting settlement/);
});

test("A late acknowledgement cannot lock another run with the same tool number", async () => {
    const f = fixture();

    f.update(frame());

    const old = f.controller.request("section");

    f.update({ status: "idle", mode: null, snapshot: null });
    f.update(frame({ runId: "run-2" }));

    f.requests[0].resolve({ ok: true });

    assert.equal(await old, false);
    assert.equal(f.view().toolEnabled, true);
    assert.equal(f.view().sectionEnabled, true);
    assert.equal(f.view().message, "");
});

test("A between-tool transition clears the previous request and its error", async () => {
    const f = fixture();

    f.update(frame());

    const pending = f.controller.request("tool");

    f.requests[0].resolve({ ok: false, error: "Old tool" });
    await pending;

    f.update(frame({ phase: "between-tools", tool: null }));

    assert.equal(f.view().toolEnabled, false);
    assert.equal(f.view().message, "");

    f.update(frame({
        tool: { ...frame().snapshot.tool, id: "agent-tool-3", ordinal: 3 }
    }));

    assert.equal(f.view().toolEnabled, true);
});

test("Root guard availability cannot be bypassed through renderer actions", async () => {
    const f = fixture();

    f.update(frame({
        tool: { ...frame().snapshot.tool, name: "verify-root" },
        skip: { tool: false, section: false }
    }));

    assert.equal(await f.controller.request("tool"), false);
    assert.equal(await f.controller.request("section"), false);
    assert.equal(f.requests.length, 0);

    f.update(frame({ skip: { tool: true, section: false } }));

    assert.equal(await f.controller.request("section"), false);
    assert.equal(f.requests.length, 0);
});

test("Monitor distinguishes explicit skip from ordinary cancellation", () => {
    for (const action of ["tool", "section"]) {
        const current = frame({ phase: "cancelling" });

        current.snapshot.tool.skipRequested = action;

        assert.match(describeFrame(current).headline, new RegExp(`^Skipping ${action}`));
    }

    const ordinary = frame({ phase: "cancelling" });

    assert.match(describeFrame(ordinary).headline, /^Cancelling tool/);

    ordinary.snapshot.phase = "stopping";
    ordinary.snapshot.tool.skipRequested = "tool";

    assert.match(describeFrame(ordinary).headline, /^Stopping execution/);
});