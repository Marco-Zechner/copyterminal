const test = require("node:test");
const assert = require("node:assert/strict");

const { getInputState, readExecutionSnapshot } = require("../execution-monitor");

function agentSnapshot(overrides = {}) {
    return {
        runId: "run-agent",
        mode: "agent",
        phase: "running",
        nativeInteraction: true,
        elapsedMs: 2000,
        counts: { requested: 4, completed: 1, settled: 1 },
        section: { id: "agent-section-1", title: "Test" },
        tool: {
            id: "agent-tool-2", name: "exec", ordinal: 2,
            preview: "Write-Output test",
            elapsedMs: 1000, silenceMs: 500,
            hasOutput: true, terminationRequested: false
        },
        ...overrides
    };
}

function shellSnapshot(overrides = {}) {
    return {
        runId: "run-shell",
        mode: "shell",
        phase: "running",
        nativeInteraction: true,
        elapsedMs: 2000,
        counts: null,
        section: null,
        tool: {
            id: "shell", name: "shell", ordinal: null,
            elapsedMs: 2000, silenceMs: 1000,
            hasOutput: true, terminationRequested: false
        },
        ...overrides
    };
}

function agentInput(overrides = {}) {
    return {
        toolName: "exec",
        toolId: "agent-tool-2",
        sectionId: "agent-section-1",
        active: true,
        inputOpen: true,
        terminationRequested: false,
        ...overrides
    };
}

function shellInput(overrides = {}) {
    return {
        toolName: "shell",
        toolId: null,
        sectionId: null,
        active: true,
        inputOpen: true,
        terminationRequested: false,
        ...overrides
    };
}

function fixture() {
    const owner = {};
    let snapshotReads = 0;
    let inputReads = 0;
    let snapshot = agentSnapshot();
    let input = agentInput();

    const context = {
        sender: owner,
        activeSender: owner,
        activeMode: "agent",
        finishingRun: false,
        modules: {
            agent: {
                getExecutionSnapshot() {
                    snapshotReads++;
                    return snapshot;
                }
            },
            shell: {
                getExecutionSnapshot() {
                    snapshotReads++;
                    return snapshot;
                }
            }
        },
        activeInteraction: {
            getInputSnapshot() {
                inputReads++;
                return input;
            }
        }
    };

    return {
        context,
        read: overrides => readExecutionSnapshot({ ...context, ...overrides }),
        setSnapshot: value => { snapshot = value; },
        setInput: value => { input = value; },
        snapshotReads: () => snapshotReads,
        inputReads: () => inputReads
    };
}

test("Idle execution retrieval does not access backend state", () => {
    const f = fixture();

    assert.deepEqual(f.read({ activeMode: null }), {
        ok: true, snapshot: null, finishing: false
    });

    assert.equal(f.snapshotReads(), 0);
    assert.equal(f.inputReads(), 0);
});

test("An unrelated sender cannot inspect active execution telemetry", () => {
    const f = fixture();

    for (const activeMode of ["agent", "shell", "hotfix"]) {
        const result = f.read({ activeMode, sender: {} });

        assert.equal(result.ok, false);
        assert.match(result.error, /does not own/);
        assert.equal(Object.hasOwn(result, "snapshot"), false);
    }

    assert.equal(f.snapshotReads(), 0);
    assert.equal(f.inputReads(), 0);
});

test("Hotfix does not expose a fabricated Shell or Agent snapshot", () => {
    const f = fixture();

    assert.deepEqual(f.read({ activeMode: "hotfix" }), {
        ok: true, snapshot: null, finishing: false
    });

    assert.equal(f.snapshotReads(), 0);
    assert.equal(f.inputReads(), 0);
});

test("Matching Agent input state is combined with scheduler telemetry", () => {
    const f = fixture();
    const result = f.read();

    assert.equal(result.ok, true);
    assert.equal(result.finishing, false);
    assert.equal(result.snapshot.runId, "run-agent");
    assert.equal(result.snapshot.tool.id, "agent-tool-2");
    assert.equal(result.snapshot.inputState, "open");
    assert.deepEqual(result.snapshot.counts, agentSnapshot().counts);
    assert.equal(f.snapshotReads(), 1);
    assert.equal(f.inputReads(), 1);
});

test("A matching closed input remains closed during process settlement", () => {
    for (const overrides of [
        { inputOpen: false },
        { active: false, inputOpen: false },
        { terminationRequested: true }
    ]) {
        assert.equal(getInputState(agentSnapshot(), agentInput(overrides)), "closed");
    }
});

test("A previous tool's input cannot describe the current tool", () => {
    for (const overrides of [
        { toolId: "agent-tool-1" },
        { sectionId: "agent-section-2" },
        { toolName: "pwsh" }
    ]) {
        const stale = agentInput({
            active: false, inputOpen: false, ...overrides
        });

        assert.equal(getInputState(agentSnapshot(), stale), "starting");
    }
});

test("Interactive tools report starting before input attachment", () => {
    for (const name of ["exec", "pwsh", "bash"]) {
        const snapshot = agentSnapshot();

        snapshot.tool.name = name;

        assert.equal(getInputState(snapshot, null), "starting");
    }

    assert.equal(getInputState(shellSnapshot(), null), "starting");
});

test("Non-interactive policy always reports unavailable input", () => {
    assert.equal(getInputState(
        agentSnapshot({ nativeInteraction: false }), agentInput()
    ), "unavailable");

    assert.equal(getInputState(
        shellSnapshot({ nativeInteraction: false }), shellInput()
    ), "unavailable");
});

test("Filesystem and dedicated native search tools do not claim interactive input", () => {
    for (const name of [
        "git", "rg", "read", "write", "tree", "search", "replace",
        "patch", "echo", "help", "verify-root"
    ]) {
        const snapshot = agentSnapshot();

        snapshot.tool.name = name;

        assert.equal(getInputState(snapshot, null), "unavailable");
    }
});

test("Between-tool and preparation states do not expose stale input", () => {
    for (const phase of [
        "preparing", "between-tools", "between-sections", "finishing"
    ]) {
        assert.equal(getInputState(
            agentSnapshot({ phase, tool: null }), agentInput()
        ), "unavailable");
    }
});

test("Cancelled tools without a matching input attachment do not report starting", () => {
    for (const phase of ["stopping", "cancelling"]) {
        assert.equal(getInputState(
            agentSnapshot({ phase }), null
        ), "unavailable");
    }

    const snapshot = agentSnapshot();

    snapshot.tool.terminationRequested = true;

    assert.equal(getInputState(snapshot, null), "unavailable");
});

test("Shell matches its distinct interaction identity", () => {
    assert.equal(getInputState(shellSnapshot(), shellInput()), "open");

    assert.equal(getInputState(
        shellSnapshot(), shellInput({ inputOpen: false })
    ), "closed");

    assert.equal(getInputState(shellSnapshot(), agentInput()), "starting");
});

test("Shell retrieval preserves its lack of Agent progress counters", () => {
    const f = fixture();

    f.setSnapshot(shellSnapshot());
    f.setInput(shellInput());

    const result = f.read({ activeMode: "shell" });

    assert.equal(result.ok, true);
    assert.equal(result.snapshot.mode, "shell");
    assert.equal(result.snapshot.counts, null);
    assert.equal(result.snapshot.section, null);
    assert.equal(result.snapshot.inputState, "open");
});

test("Finishing state remains explicit after the execution engine settles", () => {
    const f = fixture();

    f.setSnapshot(null);

    assert.deepEqual(f.read({ finishingRun: true }), {
        ok: true, snapshot: null, finishing: true
    });

    assert.equal(f.inputReads(), 0);
});

test("Missing snapshot before backend acceptance is not a fabricated run", () => {
    const f = fixture();

    f.setSnapshot(null);

    assert.deepEqual(f.read(), {
        ok: true, snapshot: null, finishing: false
    });

    assert.equal(f.inputReads(), 0);
});

test("Mismatched backend mode is rejected before reading input state", () => {
    const f = fixture();

    f.setSnapshot(shellSnapshot());

    const result = f.read();

    assert.equal(result.ok, false);
    assert.match(result.error, /does not match/);
    assert.equal(f.inputReads(), 0);
});

test("Snapshot retrieval does not expose interaction transcripts or capabilities", () => {
    const f = fixture();

    f.setInput(agentInput({
        transcript: "PRIVATE-TRANSCRIPT",
        capability: { send() { assert.fail("Unexpected input operation"); } }
    }));

    const result = f.read();
    const serialized = JSON.stringify(result);

    assert.equal(result.snapshot.inputState, "open");
    assert.doesNotMatch(serialized, /PRIVATE-TRANSCRIPT|capability|transcript/);
});

test("Snapshot combination does not mutate the source snapshot", () => {
    const f = fixture();
    const original = Object.freeze(agentSnapshot());

    f.setSnapshot(original);

    const result = f.read();

    assert.notEqual(result.snapshot, original);
    assert.equal(Object.hasOwn(original, "inputState"), false);
    assert.equal(result.snapshot.inputState, "open");
});