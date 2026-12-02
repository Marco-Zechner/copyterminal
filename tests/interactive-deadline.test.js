const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");

const processor = require("../agent/modules/text/processor");
const { success, failure } = require("../agent/tools/tool-result");
const { MAX_SECTION_PAUSE_MS } = require("../agent/section-deadline");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const SECTION_TIMEOUT = 800;

function fixture(t, { timeout = SECTION_TIMEOUT } = {}) {
    const capabilities = [];
    const contexts = [];
    const releases = [];
    const executed = [];
    const events = [];

    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const input = [
        {
            type: "section",
            args: {
                error: "continue-next-tool",
                ...(timeout === null ? {} : { timeout: String(timeout) })
            }
        },
        { type: "pwsh", value: "first" },
        { type: "pwsh", value: "second" },
        { type: "echo", value: "same section" },
        { type: "section", args: {} },
        { type: "echo", value: "next section" }
    ];

    const tools = {
        pwsh: {
            run({ script }, context) {
                contexts.push(context);
                executed.push(script);

                return new Promise(resolve => {
                    let settled = false;

                    function release(result) {
                        if (settled) return;

                        settled = true;
                        resolve(result);
                    }

                    releases.push(release);

                    context.onInputReady({
                        send: async () => ({ ok: true }),
                        end: async () => ({ ok: true }),
                        terminate: () => ({ ok: true })
                    });

                    if (context.signal.aborted) {
                        release(failure("Cancelled"));
                    } else {
                        context.signal.addEventListener("abort",
                            () => release(failure("Cancelled")), { once: true });
                    }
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

    const started = processor.run({
        input, tools, cwd: os.tmpdir(),
        nativeInteraction: true,
        onInputReady(capability) {
            capabilities.push(capability);
        },
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
        },
        onExit: resolveExit
    });

    assert.equal(started.ok, true, started.error);

    let completed = false;

    void done.then(() => { completed = true; });

    t.after(async () => {
        if (!completed) processor.stop();
        await done;
    });

    async function until(predicate, message) {
        const deadline = Date.now() + 3000;

        while (!predicate()) {
            if (completed) throw new Error("Run finished unexpectedly: " + message);
            if (Date.now() >= deadline) throw new Error(message);

            await sleep(5);
        }
    }

    function statuses() {
        return events.filter(event => event.event === "tool-end").map(event => event.status);
    }

    return { capabilities, contexts, releases, executed, done, until, statuses };
}

test("A paused interactive tool survives the original section deadline and resumes explicitly", {
    timeout: 5000
}, async t => {
    const f = fixture(t);
    const capability = f.capabilities[0];
    const initial = capability.getDeadlineState();

    assert.equal(initial.finite, true);
    assert.equal(initial.paused, false);

    const paused = capability.pauseDeadline();

    assert.equal(paused.ok, true);
    assert.equal(paused.deadline.paused, true);
    assert.ok(paused.deadline.remainingMs > 0);

    await sleep(SECTION_TIMEOUT + 100);

    assert.equal(f.contexts[0].signal.aborted, false);
    assert.deepEqual(f.executed, ["first"]);
    assert.equal(capability.getDeadlineState().paused, true);

    assert.equal(capability.pauseDeadline().ok, false);

    const resumed = capability.resumeDeadline();

    assert.equal(resumed.ok, true);
    assert.equal(resumed.deadline.paused, false);
    assert.ok(Math.abs(resumed.deadline.remainingMs - paused.deadline.remainingMs) < 5);

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.executed, ["first", "next section"]);
    assert.deepEqual(f.statuses(), ["interrupted", "skipped", "skipped", "done"]);
});

test("Natural tool completion resumes the deadline and retains the shared allowance", {
    timeout: 5000
}, async t => {
    const f = fixture(t, { timeout: 2000 });
    const first = f.capabilities[0];

    assert.equal(first.pauseDeadline().ok, true);

    await sleep(80);

    f.releases[0](success());

    await f.until(() => f.capabilities.length === 2, "Second tool did not start.");

    const second = f.capabilities[1];
    const state = second.getDeadlineState();

    assert.equal(state.paused, false);
    assert.ok(state.pauseRemainingMs < MAX_SECTION_PAUSE_MS);
    assert.ok(state.pauseRemainingMs > 0);

    assert.equal(first.pauseDeadline().ok, false);
    assert.equal(first.resumeDeadline().ok, false);

    assert.equal(second.pauseDeadline().ok, true);
    assert.equal(second.resumeDeadline().ok, true);

    f.releases[1](success());

    assert.equal((await f.done).code, 0);
    assert.deepEqual(f.executed, ["first", "second", "same section", "next section"]);
    assert.deepEqual(f.statuses(), ["done", "done", "done", "done"]);
});

test("Whole-run Stop overrides a paused deadline", {
    timeout: 5000
}, async t => {
    const f = fixture(t);

    assert.equal(f.capabilities[0].pauseDeadline().ok, true);
    assert.equal(processor.stop().ok, true);

    const exit = await f.done;

    assert.equal(exit.signal, "stopped");
    assert.equal(exit.code, null);
    assert.equal(f.contexts[0].signal.aborted, true);
    assert.deepEqual(f.executed, ["first"]);
    assert.deepEqual(f.statuses(), ["interrupted", "skipped", "skipped", "skipped"]);
});

test("Scoped termination resumes the deadline before cancellation settlement", {
    timeout: 5000
}, async t => {
    const f = fixture(t);
    const capability = f.capabilities[0];

    assert.equal(capability.pauseDeadline().ok, true);
    assert.equal(capability.terminate().ok, true);
    assert.equal(capability.getDeadlineState().paused, false);

    // Keep the mock process unsettled so that normal timeout handling
    // must interrupt it.
    assert.equal((await f.done).code, 1);

    assert.equal(f.contexts[0].signal.aborted, true);
    assert.deepEqual(f.executed, ["first", "next section"]);
    assert.deepEqual(f.statuses(), ["interrupted", "skipped", "skipped", "done"]);
});

test("Sending EOF resumes the deadline", {
    timeout: 5000
}, async t => {
    const f = fixture(t);
    const capability = f.capabilities[0];

    assert.equal(capability.pauseDeadline().ok, true);
    assert.equal((await capability.end()).ok, true);
    assert.equal(capability.getDeadlineState().paused, false);

    assert.equal((await f.done).code, 1);
    assert.equal(f.contexts[0].signal.aborted, true);
    assert.deepEqual(f.executed, ["first", "next section"]);
});

test("Unlimited Agent sections reject suspension without changing execution", {
    timeout: 5000
}, async t => {
    const f = fixture(t, { timeout: null });
    const first = f.capabilities[0];

    assert.equal(first.getDeadlineState().finite, false);
    assert.equal(first.pauseDeadline().ok, false);
    assert.equal(first.resumeDeadline().ok, false);

    f.releases[0](success());

    await f.until(() => f.capabilities.length === 2, "Second tool did not start.");

    f.releases[1](success());

    assert.equal((await f.done).code, 0);
    assert.deepEqual(f.statuses(), ["done", "done", "done", "done"]);
});

test("A real interactive PowerShell tool can survive its original section deadline", {
    skip: process.platform !== "win32",
    timeout: 20000
}, async t => {
    const agent = require("../agent");
    const { createInteractionRun } = require("../shell/interaction-session");

    const owner = {};
    const snapshots = [];
    const output = [];

    let resolveExit;
    let completed = false;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const interaction = createInteractionRun({
        owner, mode: "agent", cwd: os.tmpdir(),
        publish: snapshot => snapshots.push(snapshot),
        stop: () => agent.stop()
    });

    const source = [
        "@agent-start",
        "~~:section timeout=4000 error=continue-next-tool",
        "~~:pwsh",
        "```powershell",
        '[Console]::Write("Enter value: ")',
        "$answer = [Console]::ReadLine()",
        'Write-Output "RECEIVED=$answer"',
        "```",
        "~~:echo AFTER-INTERACTION",
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const started = agent.run({
        input: parsed.cleanedInput,
        cwd: os.tmpdir(),
        nativeInteraction: true,
        onInputReady: interaction.attach,
        onOutput(text, metadata) {
            if (!metadata?.event && metadata?.stream !== "diagnostic") {
                output.push(metadata?.processedText ?? text);
            }
        },
        onExit(result) {
            completed = true;
            interaction.finish();
            resolveExit(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    t.after(async () => {
        if (!completed) agent.stop();
        await done;
    });

    const promptDeadline = Date.now() + 3500;

    while (!snapshots.at(-1)?.transcript.includes("Enter value: ")) {
        if (completed) throw new Error("Process exited before its prompt.");
        if (Date.now() >= promptDeadline) throw new Error("Input prompt timed out.");

        await sleep(20);
    }

    const id = snapshots.at(-1).id;
    const operate = (action, extra = {}) => interaction.operate(owner, { id, action, ...extra });

    const paused = await operate("pause-deadline");

    assert.equal(paused.ok, true);
    assert.equal(paused.deadline.paused, true);

    await sleep(4200);

    assert.equal(completed, false);

    const waiting = await operate("deadline-state");

    assert.equal(waiting.ok, true);
    assert.equal(waiting.deadline.paused, true);
    assert.ok(waiting.deadline.pauseRemainingMs < paused.deadline.pauseRemainingMs);

    assert.equal((await operate("send", { value: "42\r\n", echo: true })).ok, true);

    const exit = await done;

    assert.equal(exit.code, 0, output.join(""));
    assert.match(output.join(""), /RECEIVED=42/);
    assert.match(output.join(""), /AFTER-INTERACTION/);
    assert.match(output.join(""), /Sections timed out: 0/);
    assert.equal(snapshots.at(-1).type, "close");
    assert.equal(snapshots.at(-1).deadline, null);
    assert.equal((await operate("pause-deadline")).ok, false);
});

test("A tool cannot suspend an expired deadline before its timer callback executes", {
    timeout: 5000
}, async t => {
    const f = fixture(t, { timeout: 100 });

    const capability = f.capabilities[0];
    const context = f.contexts[0];
    const { performance } = require("node:perf_hooks");

    while (performance.now() < context.deadline + 5) {}

    assert.equal(capability.pauseDeadline().ok, false);
    assert.equal(context.signal.aborted, true);

    assert.equal((await f.done).code, 1);
    assert.deepEqual(f.executed, ["first", "next section"]);
});