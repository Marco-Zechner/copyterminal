const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");

const processor = require("../agent/modules/text/processor");
const agent = require("../agent");
const { success, failure } = require("../agent/tools/tool-result");
const { createInteractionRun } = require("../shell/interaction-session");

function start(input, tools, runner = processor) {
    const owner = {};
    const events = [];
    const snapshots = [];
    const output = [];

    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const interaction = createInteractionRun({
        owner,
        mode: "agent",
        cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: () => runner.stop()
    });

    const started = runner.run({
        input, tools, cwd: os.tmpdir(),
        nativeInteraction: true,
        onInputReady: interaction.attach,
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else if (metadata?.stream !== "diagnostic") {
                output.push(metadata?.processedText ?? text);
            }
        },
        onExit(result) {
            interaction.finish();
            resolveExit(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    return {
        owner, events, snapshots, output, done, interaction,
        latest: () => snapshots.at(-1),
        operate: (id, action, extra = {}) => interaction.operate(owner, { id, action, ...extra })
    };
}

function fixture(t, policy, { rejectTermination = false, timeout } = {}) {
    const executed = [];
    let release;
    let terminationCount = 0;
    let sendCount = 0;

    const input = [
        {
            type: "section",
            args: {
                error: policy,
                ...(timeout !== undefined ? { timeout: String(timeout) } : {})
            }
        },
        { type: "pwsh", value: "waiting" },
        { type: "echo", value: "same section" },
        { type: "section", args: {} },
        { type: "echo", value: "next section" }
    ];

    const tools = {
        pwsh: {
            run({ script }, context) {
                executed.push(script);

                return new Promise(resolve => {
                    let settled = false;

                    const observer = context.onInputReady({
                        send: async () => {
                            sendCount++;
                            return { ok: true };
                        },
                        end: async () => ({ ok: true }),
                        terminate: () => {
                            terminationCount++;

                            return rejectTermination
                                ? { ok: false, error: "Termination unavailable" }
                                : { ok: true };
                        }
                    });

                    release = result => {
                        if (settled) return;

                        settled = true;
                        observer.close();
                        resolve(result);
                    };

                    context.signal.addEventListener("abort",
                        () => release(failure("Run cancelled")), { once: true });
                });
            }
        },
        echo: {
            run(value) {
                executed.push(value);
                return success();
            }
        }
    };

    const run = start(input, tools);

    t.after(async () => {
        release?.(failure("Test cleanup"));
        await run.done;
    });

    return {
        ...run, executed,
        release: result => release(result),
        terminationCount: () => terminationCount,
        sendCount: () => sendCount
    };
}

function statuses(run, eventName) {
    return run.events.filter(event => event.event === eventName).map(event => event.status);
}

for (const scenario of [
    {
        policy: "stop",
        executed: ["waiting"],
        tools: ["interrupted", "skipped", "skipped"],
        sections: ["failed", "skipped"]
    },
    {
        policy: "skip-section",
        executed: ["waiting", "next section"],
        tools: ["interrupted", "skipped", "done"],
        sections: ["failed", "done"]
    },
    {
        policy: "continue-next-tool",
        executed: ["waiting", "same section", "next section"],
        tools: ["interrupted", "done", "done"],
        sections: ["failed", "done"]
    }
]) {
    test(`Scoped termination respects error=${scenario.policy} after settlement`, async t => {
        const run = fixture(t, scenario.policy);
        const session = run.latest();

        assert.equal(session.canTerminate, true);
        assert.equal(session.terminationRequested, false);

        const result = await run.operate(session.id, "terminate");

        assert.equal(result.ok, true);
        assert.equal(run.terminationCount(), 1);
        assert.equal(run.latest().terminationRequested, true);
        assert.equal(run.latest().canTerminate, false);
        assert.equal(run.latest().inputOpen, false);

        await new Promise(resolve => setImmediate(resolve));

        assert.deepEqual(run.executed, ["waiting"]);
        assert.deepEqual(statuses(run, "tool-end"), []);

        const overlap = processor.run({
            input: [], tools: {}, onOutput() {}, onExit() {}
        });

        assert.equal(overlap.ok, false);

        // Termination has been requested, but the original tool has
        // not settled. No later operation may start yet.
        assert.equal((await run.operate(session.id, "terminate")).ok, false);
        assert.equal((await run.operate(session.id, "send", { value: "late\r\n" })).ok, false);
        assert.equal(run.terminationCount(), 1);
        assert.equal(run.sendCount(), 0);

        run.release(failure("Process terminated"));

        const exit = await run.done;

        assert.equal(exit.code, 1);
        assert.equal(exit.signal, null);
        assert.deepEqual(run.executed, scenario.executed);
        assert.deepEqual(statuses(run, "tool-end"), scenario.tools);
        assert.deepEqual(statuses(run, "section-end"), scenario.sections);

        const output = run.output.join("");

        assert.match(output, /\[Tool interrupted\] Interactive tool terminated by user\./);
        assert.match(output, /Tool calls interrupted: 1/);
        assert.match(output, /Tool execution failures \(thrown\/structured\): 0/);
        assert.equal((await run.operate(session.id, "terminate")).ok, false);
    });
}

test("Explicit termination cannot be reported as success even if the tool returns success", async t => {
    const run = fixture(t, "continue-next-tool");

    assert.equal((await run.operate(run.latest().id, "terminate")).ok, true);

    run.release(success());

    assert.equal((await run.done).code, 1);
    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "done", "done"]);
});

test("Rejected termination leaves normal execution and input available", async t => {
    const run = fixture(t, "continue-next-tool", { rejectTermination: true });
    const id = run.latest().id;

    assert.equal((await run.operate(id, "terminate")).ok, false);
    assert.equal(run.latest().terminationRequested, false);
    assert.equal(run.latest().inputOpen, true);
    assert.equal(run.latest().canTerminate, true);

    assert.equal((await run.operate(id, "send", { value: "answer\r\n" })).ok, true);
    assert.equal(run.sendCount(), 1);

    run.release(success());

    assert.equal((await run.done).code, 0);
    assert.deepEqual(statuses(run, "tool-end"), ["done", "done", "done"]);
});

test("Whole-run Stop takes precedence over pending scoped termination", async t => {
    const run = fixture(t, "continue-next-tool");
    const id = run.latest().id;

    assert.equal((await run.operate(id, "terminate")).ok, true);
    assert.equal((await run.operate(id, "stop")).ok, true);

    const exit = await run.done;

    assert.equal(exit.code, null);
    assert.equal(exit.signal, "stopped");
    assert.deepEqual(run.executed, ["waiting"]);
    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "skipped"]);
});

for (const policy of ["stop", "skip-section", "continue-next-tool"]) {
    test(`Section timeout takes precedence over pending termination with error=${policy}`, {
        timeout: 5000
    }, async t => {
        const run = fixture(t, policy, { timeout: 1000 });
        const id = run.latest().id;

        assert.equal((await run.operate(id, "terminate")).ok, true);
        assert.equal(run.latest().terminationRequested, true);
        assert.equal(run.terminationCount(), 1);
        assert.deepEqual(run.executed, ["waiting"]);

        // Do not manually settle the tool. Its cumulative section
        // deadline must remain active during pending termination.
        const exit = await run.done;
        const output = run.output.join("");

        assert.match(output, /Sections timed out: 1/);
        assert.match(output, /Tool calls interrupted: 1/);
        assert.match(output, /\[Section timeout\]/);
        assert.doesNotMatch(output, /\[Tool interrupted\] Interactive tool terminated by user/);

        const interrupted = run.events.find(event =>
            event.event === "tool-end" && event.status === "interrupted");

        assert.equal(interrupted?.error, "Section deadline exceeded.");

        if (policy === "stop") {
            assert.equal(exit.code, null);
            assert.equal(exit.signal, "timeout");
            assert.deepEqual(run.executed, ["waiting"]);
            assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "skipped"]);
            assert.deepEqual(statuses(run, "section-end"), ["interrupted", "skipped"]);
        } else {
            assert.equal(exit.code, 1);
            assert.equal(exit.signal, null);
            assert.deepEqual(run.executed, ["waiting", "next section"]);
            assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "done"]);
            assert.deepEqual(statuses(run, "section-end"), ["interrupted", "done"]);
        }

        assert.equal((await run.operate(id, "terminate")).ok, false);
    });
}

test("Scoped termination rejects incorrect sender and session identity", async t => {
    const run = fixture(t, "continue-next-tool");
    const id = run.latest().id;

    assert.equal((await run.interaction.operate({}, { id, action: "terminate" })).ok, false);
    assert.equal((await run.operate("wrong-id", "terminate")).ok, false);
    assert.equal(run.terminationCount(), 0);

    run.release(success());

    assert.equal((await run.done).code, 0);
});

test("Shell sessions cannot acquire individual Agent termination", async () => {
    const owner = {};
    const snapshots = [];
    let called = false;

    const interaction = createInteractionRun({
        owner, mode: "shell", cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: () => ({ ok: true })
    });

    interaction.attach({
        send: async () => ({ ok: true }),
        end: async () => ({ ok: true }),
        terminate: () => {
            called = true;
            return { ok: true };
        }
    });

    try {
        const session = snapshots.at(-1);

        assert.equal(session.canTerminate, false);
        assert.equal((await interaction.operate(owner, {
            id: session.id, action: "terminate"
        })).ok, false);
        assert.equal(called, false);
    } finally {
        interaction.finish();
    }
});

test("An interaction without termination capability remains usable", async () => {
    const owner = {};
    const snapshots = [];

    const interaction = createInteractionRun({
        owner, mode: "agent", cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: () => ({ ok: true })
    });

    interaction.attach({
        send: async () => ({ ok: true }),
        end: async () => ({ ok: true })
    });

    try {
        const session = snapshots.at(-1);

        assert.equal(session.canTerminate, false);
        assert.equal((await interaction.operate(owner, {
            id: session.id, action: "terminate"
        })).ok, false);

        assert.equal((await interaction.operate(owner, {
            id: session.id, action: "send", value: "answer\r\n"
        })).ok, true);
    } finally {
        interaction.finish();
    }
});

test("A stale process cannot terminate its successor", async () => {
    const owner = {};
    const snapshots = [];
    let terminations = 0;

    const interaction = createInteractionRun({
        owner, mode: "agent", cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: () => ({ ok: true })
    });

    const capability = {
        send: async () => ({ ok: true }),
        end: async () => ({ ok: true }),
        terminate: () => {
            terminations++;
            return { ok: true };
        }
    };

    try {
        const first = interaction.attach(capability);
        const firstId = snapshots.at(-1).id;

        first.close();

        interaction.attach(capability);

        const secondId = snapshots.at(-1).id;

        assert.notEqual(firstId, secondId);
        assert.equal((await interaction.operate(owner, {
            id: firstId, action: "terminate"
        })).ok, false);
        assert.equal(terminations, 0);

        assert.equal((await interaction.operate(owner, {
            id: secondId, action: "terminate"
        })).ok, true);
        assert.equal(terminations, 1);
    } finally {
        interaction.finish();
    }
});

test("Scoped termination cancels the actual PowerShell tool and continues the Agent batch", {
    skip: process.platform !== "win32",
    timeout: 15000
}, async t => {
    const source = [
        "@agent-start",
        "~~:section error=continue-next-tool",
        "~~:pwsh",
        "```powershell",
        '[Console]::Write("Enter value: ")',
        "$answer = [Console]::ReadLine()",
        'Write-Output "UNEXPECTED-SCRIPT-CONTINUATION"',
        "```",
        "~~:echo AFTER-TERMINATED-TOOL",
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const run = start(parsed.cleanedInput, undefined, agent);

    let completed = false;

    void run.done.then(() => { completed = true; });

    t.after(async () => {
        if (!completed) agent.stop();
        await run.done;
    });

    const deadline = Date.now() + 8000;

    while (!run.latest()?.transcript.includes("Enter value: ")) {
        if (completed) throw new Error("Process exited before its prompt.");
        if (Date.now() >= deadline) throw new Error("Input prompt timed out.");

        await new Promise(resolve => setTimeout(resolve, 20));
    }

    const id = run.latest().id;

    assert.equal(run.latest().canTerminate, true);
    assert.equal((await run.operate(id, "terminate")).ok, true);

    const exit = await run.done;
    const output = run.output.join("");

    assert.equal(exit.code, 1);
    assert.equal(exit.signal, null);
    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "done"]);
    assert.match(output, /AFTER-TERMINATED-TOOL/);
    assert.doesNotMatch(output, /UNEXPECTED-SCRIPT-CONTINUATION/);
    assert.match(output, /Interactive tool terminated by user/);
    assert.equal(run.latest().type, "close");
    assert.equal(run.latest().canTerminate, false);
});