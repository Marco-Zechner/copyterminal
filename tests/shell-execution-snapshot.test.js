const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");

const shell = require("../shell");
const agent = require("../agent");
const processor = require("../agent/modules/text/processor");
const { createInteractionRun } = require("../shell/interaction-session");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const windowsOnly = { skip: process.platform !== "win32", timeout: 20000 };

async function until(predicate, message) {
    const deadline = Date.now() + 8000;

    while (!predicate()) {
        if (Date.now() >= deadline) assert.fail(message);
        await sleep(10);
    }
}

function startShell(t, {
    input, nativeInteraction = true
}) {
    const output = [];
    const snapshots = [];
    const owner = {};

    let completed = false;
    let exit;
    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const interaction = nativeInteraction ? createInteractionRun({
        owner, mode: "shell", cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: shell.stop
    }) : null;

    const started = shell.run({
        input, cwd: os.tmpdir(), nativeInteraction,
        onInputReady: interaction?.attach,
        onOutput(text) { output.push(text); },
        onExit(result) {
            exit = result;
            completed = true;
            interaction?.finish();
            resolveExit(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    t.after(async () => {
        if (!completed) shell.stop();
        await done;
    });

    return {
        done, owner, interaction, snapshots,
        getExit: () => exit,
        text: () => output.join("")
    };
}

test("Public Agent API exposes the authoritative processor snapshot", () => {
    assert.equal(agent.getExecutionSnapshot, processor.getExecutionSnapshot);
    assert.equal(agent.getExecutionSnapshot(), null);
});

test("Idle Shell has no execution snapshot", () => {
    assert.equal(shell.getExecutionSnapshot(), null);
});

test("Interaction monitor provides compact detached input state", async () => {
    const owner = {};
    const events = [];

    let sends = 0;
    let endings = 0;

    const interaction = createInteractionRun({
        owner, mode: "agent", cwd: os.tmpdir(),
        publish: value => events.push(value),
        stop: () => ({ ok: true })
    });

    assert.equal(interaction.getInputSnapshot(), null);

    const capability = {
        send: async () => {
            sends++;
            return { ok: true };
        },
        end: async () => {
            endings++;
            return { ok: true };
        }
    };

    const first = interaction.attach(capability, {
        toolName: "exec", toolId: "agent-tool-1",
        sectionId: "agent-section-1"
    });

    try {
        const input = interaction.getInputSnapshot();

        assert.deepEqual(input, {
            toolName: "exec", toolId: "agent-tool-1",
            sectionId: "agent-section-1", active: true,
            inputOpen: true, terminationRequested: false
        });

        input.inputOpen = false;
        input.toolId = "modified";

        const eventCount = events.length;

        for (let i = 0; i < 100; i++) {
            const next = interaction.getInputSnapshot();

            assert.equal(next.inputOpen, true);
            assert.equal(next.toolId, "agent-tool-1");
            assert.equal(Object.hasOwn(next, "transcript"), false);
            assert.equal(Object.hasOwn(next, "capability"), false);
        }

        assert.equal(events.length, eventCount);
        assert.equal(sends, 0);
        assert.equal(endings, 0);
    } finally {
        first.close();
        interaction.finish();
    }

    assert.equal(interaction.getInputSnapshot(), null);

    // Polling alone must not make an otherwise unused session archival.
    assert.equal(interaction.finish().sessions.length, 0);
});

test("Input snapshots follow closure and do not confuse consecutive tools", async () => {
    const owner = {};
    const events = [];

    const interaction = createInteractionRun({
        owner, mode: "agent", cwd: os.tmpdir(),
        publish: value => events.push(value),
        stop: () => ({ ok: true })
    });

    const capability = {
        send: async () => ({ ok: true }),
        end: async () => ({ ok: true })
    };

    const first = interaction.attach(capability, {
        sectionId: "agent-section-1",
        toolId: "agent-tool-1",
        toolName: "exec"
    });

    try {
        const ended = await interaction.operate(owner, {
            id: events[0].id, action: "end"
        });

        assert.equal(ended.ok, true);
        assert.equal(interaction.getInputSnapshot().active, true);
        assert.equal(interaction.getInputSnapshot().inputOpen, false);

        first.close();

        const closed = interaction.getInputSnapshot();

        assert.equal(closed.toolId, "agent-tool-1");
        assert.equal(closed.active, false);
        assert.equal(closed.inputOpen, false);

        const second = interaction.attach(capability, {
            sectionId: "agent-section-2",
            toolId: "agent-tool-2",
            toolName: "pwsh"
        });

        first.inputClosed("Stale callback");
        first.close();

        const next = interaction.getInputSnapshot();

        assert.equal(next.sectionId, "agent-section-2");
        assert.equal(next.toolId, "agent-tool-2");
        assert.equal(next.active, true);
        assert.equal(next.inputOpen, true);

        second.close();
    } finally {
        interaction.finish();
    }

    assert.equal(interaction.getInputSnapshot(), null);
});

test("Real interactive Shell measures activity and input closure independently", windowsOnly, async t => {
    const f = startShell(t, {
        input: [
            "Write-Output 'SNAPSHOT_READY'",
            "$null = [Console]::ReadLine()",
            "Write-Output 'SNAPSHOT_RECEIVED'",
            "$null = [Console]::ReadLine()",
            "Write-Output 'SNAPSHOT_EOF'"
        ].join("\n")
    });

    const initial = shell.getExecutionSnapshot();

    assert.equal(initial.mode, "shell");
    assert.equal(initial.phase, "running");
    assert.equal(initial.nativeInteraction, true);
    assert.equal(initial.counts, null);
    assert.equal(initial.section, null);
    assert.equal(initial.tool.id, "shell");
    assert.equal(initial.tool.ordinal, null);

    await until(() => f.text().includes("SNAPSHOT_READY"),
        "Shell did not reach its first input operation");

    const ready = shell.getExecutionSnapshot();

    assert.equal(ready.runId, initial.runId);
    assert.equal(ready.tool.hasOutput, true);
    assert.equal(f.interaction.getInputSnapshot().inputOpen, true);

    await sleep(100);

    const waiting = shell.getExecutionSnapshot();

    assert.ok(waiting.elapsedMs >= ready.elapsedMs);
    assert.ok(waiting.tool.silenceMs >= ready.tool.silenceMs);

    const id = f.snapshots[0].id;

    const sent = await f.interaction.operate(f.owner, {
        id, action: "send", value: "continue\r\n", echo: false
    });

    assert.equal(sent.ok, true, sent.error);

    await until(() => f.text().includes("SNAPSHOT_RECEIVED"),
        "Shell did not receive the submitted input");

    const received = shell.getExecutionSnapshot();

    assert.equal(received.runId, initial.runId);
    assert.equal(received.tool.hasOutput, true);
    assert.ok(received.tool.silenceMs < received.tool.elapsedMs);

    const ended = await f.interaction.operate(f.owner, {
        id, action: "end"
    });

    assert.equal(ended.ok, true, ended.error);
    assert.notEqual(f.interaction.getInputSnapshot()?.inputOpen, true);

    const exit = await f.done;

    assert.equal(exit.code, 0, f.text());
    assert.match(f.text(), /SNAPSHOT_EOF/);
    assert.equal(shell.getExecutionSnapshot(), null);
});

test("Non-interactive Shell still exposes execution telemetry", windowsOnly, async t => {
    const f = startShell(t, {
        nativeInteraction: false,
        input: "Write-Output 'NONINTERACTIVE_READY'; Start-Sleep -Seconds 2"
    });

    const initial = shell.getExecutionSnapshot();

    assert.equal(initial.nativeInteraction, false);
    assert.equal(initial.mode, "shell");
    assert.equal(f.interaction, null);

    await until(() => f.text().includes("NONINTERACTIVE_READY"),
        "Non-interactive Shell produced no output");

    const current = shell.getExecutionSnapshot();

    assert.ok(current, "Shell exited before its activity snapshot was inspected");
    assert.equal(current.runId, initial.runId);
    assert.equal(current.tool.hasOutput, true);

    const result = await f.done;

    assert.equal(result.code, 0, f.text());
    assert.equal(shell.getExecutionSnapshot(), null);
});

test("Shell Stop retains its execution identity until settlement", windowsOnly, async t => {
    const f = startShell(t, {
        input: "Write-Output 'STOP_READY'; $null = [Console]::ReadLine()"
    });

    await until(() => f.text().includes("STOP_READY"),
        "Shell did not reach the input operation");

    const before = shell.getExecutionSnapshot();
    const result = shell.stop();

    assert.equal(result.ok, true, result.error);

    const stopping = shell.getExecutionSnapshot();

    assert.equal(stopping.runId, before.runId);
    assert.equal(stopping.phase, "stopping");

    await f.done;

    assert.equal(shell.getExecutionSnapshot(), null);
});

test("Consecutive Shell runs use distinct identities", windowsOnly, async t => {
    const first = startShell(t, {
        nativeInteraction: false, input: "Write-Output first"
    });

    const initial = shell.getExecutionSnapshot();

    initial.runId = "modified";

    assert.notEqual(shell.getExecutionSnapshot().runId, "modified");

    const firstId = shell.getExecutionSnapshot().runId;

    assert.equal((await first.done).code, 0);

    const second = startShell(t, {
        nativeInteraction: false, input: "Write-Output second"
    });

    assert.notEqual(shell.getExecutionSnapshot().runId, firstId);

    assert.equal((await second.done).code, 0);
    assert.equal(shell.getExecutionSnapshot(), null);
});