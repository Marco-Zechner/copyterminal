const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const agent = require("../agent");
const shell = require("../shell");

const linuxOnly = { skip: process.platform !== "linux", timeout: 25000 };

function bounded(promise, message, timeout = 10000) {
    return Promise.race([
        promise,
        delay(timeout, null, { ref: false }).then(() => {
            throw new Error(message);
        })
    ]);
}

function batch(lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

function bash(script) {
    return ["~~:bash", "```bash", script, "```"];
}

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-linux-lifecycle-"));
    const runs = [];

    t.after(async () => {
        for (const run of runs) {
            if (run.result === undefined) {
                run.module.stop();

                await bounded(run.completion, "Process failed to settle during test cleanup", 5000);
            }
        }

        fs.rmSync(cwd, { recursive: true, force: true });
    });

    function start(mode, input, nativeInteraction = true) {
        const module = mode === "agent" ? agent : shell;
        const frames = [];
        const events = [];
        const inputs = [];

        let resolve;
        const completion = new Promise(done => { resolve = done; });

        const run = {
            module, completion, frames, events, inputs,
            result: undefined,
            text: () => frames.map(frame => frame.text).join(""),
            statuses: () => events.filter(event => event.event === "tool-end").map(event => event.status),
            snapshot: () => module.getExecutionSnapshot()
        };

        const started = module.run({
            cwd, input, nativeInteraction,

            onOutput(text, metadata) {
                if (metadata?.event) {
                    events.push(metadata);
                } else {
                    frames.push({ text, ...metadata });
                }
            },

            onInputReady(capability, identity) {
                const record = { capability, identity, output: "" };
                inputs.push(record);

                return {
                    output(text) {
                        record.output += text;
                    }
                };
            },

            onExit(result) {
                run.result = result;
                resolve(result);
            }
        });

        assert.equal(started.ok, true, started.error);

        runs.push(run);

        run.until = async (predicate, message, timeout = 5000) => {
            const deadline = Date.now() + timeout;

            while (Date.now() < deadline) {
                if (predicate()) return;

                if (run.result !== undefined) {
                    throw new Error(`${message}: execution already ended\n${run.text()}`);
                }

                await delay(10);
            }

            throw new Error(`${message}\n${run.text()}`);
        };

        run.prompt = async (index, text) => {
            await run.until(
                () => run.inputs[index]?.output.includes(text),
                `Prompt not received: ${text}`
            );

            return run.inputs[index].capability;
        };

        run.finish = async () => {
            const result = await bounded(completion, `Execution did not settle\n${run.text()}`);

            assert.equal(module.getExecutionSnapshot(), null, "Completed execution retained its snapshot");

            return result;
        };

        return run;
    }

    return {
        cwd, start,
        exists: name => fs.existsSync(path.join(cwd, name)),
        read: name => fs.readFileSync(path.join(cwd, name), "utf8")
    };
}

function skipRequest(run, action) {
    const current = run.snapshot();

    assert.ok(current, "Missing execution snapshot");
    assert.equal(current.phase, "running");
    assert.equal(current.skip[action], true);

    return {
        action, runId: current.runId,
        sectionId: current.section.id,
        toolId: current.tool.id
    };
}

test("Linux Shell handles partial stderr and stdout prompts with exact UTF-8 input", linuxOnly, async t => {
    const f = fixture(t);

    const run = f.start("shell", [
        "printf 'FIRST> ' >&2",
        "IFS= read -r -t 12 first || exit 7",
        "printf 'SECOND> '",
        "IFS= read -r -t 12 second || exit 8",
        'printf "%s|%s\\n" "$first" "$second" > answers.txt'
    ].join("\n"));

    const capability = await run.prompt(0, "FIRST> ");

    assert.equal((await capability.send("Grüße\\path\n")).ok, true);

    await run.prompt(0, "SECOND> ");

    assert.equal((await capability.send("  second  \n")).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.text());
    assert.equal(f.read("answers.txt"), "Grüße\\path|  second  \n");
    assert.equal(run.inputs.length, 1);
    assert.equal((await capability.send("stale\n")).ok, false);
});

test("Successive Linux Bash and exec tools retain separate input identities", linuxOnly, async t => {
    const f = fixture(t);

    const run = f.start("agent", batch([
        ...bash([
            "printf 'BASH-PROMPT> '",
            "IFS= read -r -t 12 answer || exit 7",
            'printf "%s\\n" "$answer" > first.txt'
        ].join("\n")),
        '~~:exec printf "EXEC-PROMPT> " >&2; IFS= read -r -t 12 answer || exit 8; printf "%s\\n" "$answer" > second.txt',
        "~~:echo RECOVERED"
    ]));

    const first = await run.prompt(0, "BASH-PROMPT> ");

    assert.equal(run.inputs[0].identity.toolName, "bash");
    assert.equal((await first.send("first answer\n")).ok, true);

    const second = await run.prompt(1, "EXEC-PROMPT> ");

    assert.equal(run.inputs[1].identity.toolName, "exec");

    assert.notEqual(
        run.inputs[0].identity.toolId,
        run.inputs[1].identity.toolId
    );

    assert.equal((await first.send("stale answer\n")).ok, false);
    assert.equal((await second.send("second answer\n")).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.text());
    assert.deepEqual(run.statuses(), ["done", "done", "done"]);
    assert.equal(f.read("first.txt"), "first answer\n");
    assert.equal(f.read("second.txt"), "second answer\n");
    assert.equal((await second.send("stale\n")).ok, false);
});

test("Linux Shell and Agent support explicit EOF and natural continuation", linuxOnly, async t => {
    const f = fixture(t);

    for (const mode of ["shell", "agent"]) {
        const script = [
            "printf 'EOF-PROMPT> '",
            "if IFS= read -r -t 12 answer; then exit 9; fi",
            `printf 'EOF\\n' > ${mode}-eof.txt`
        ].join("\n");

        const input = mode === "shell" ? script : batch([
            ...bash(script),
            "~~:echo AFTER-EOF"
        ]);

        const run = f.start(mode, input);
        const capability = await run.prompt(0, "EOF-PROMPT> ");

        assert.equal((await capability.end()).ok, true);
        assert.equal((await capability.send("late\n")).ok, false);

        const result = await run.finish();

        assert.equal(result.code, 0, run.text());
        assert.equal(f.read(`${mode}-eof.txt`), "EOF\n");

        if (mode === "agent") {
            assert.deepEqual(run.statuses(), ["done", "done"]);
        }
    }
});

for (const tool of ["bash", "exec"]) {
    for (const action of ["tool", "section"]) {
        test(`Linux ${tool} supports Skip ${action} with real process cancellation`, linuxOnly, async t => {
            const f = fixture(t);

            const script = "printf ready > ready.txt; sleep 12; printf bad > unexpected.txt";

            const invocation = tool === "bash"
                ? bash(script)
                : [`~~:exec ${script}`];

            const nativeInteraction = tool === "bash";

            const run = f.start("agent", batch([
                '~~:section title="First section" timeout=15000 error=stop',
                ...invocation,
                "~~:echo SAME-SECTION",
                '~~:section title="Second section"',
                "~~:echo NEXT-SECTION"
            ]), nativeInteraction);

            await run.until(
                () => f.exists("ready.txt") && run.snapshot()?.tool?.name === tool,
                "Process did not become ready"
            );

            const request = skipRequest(run, action);
            const accepted = agent.requestSkip(request);

            assert.equal(accepted.ok, true, accepted.error);

            const result = await run.finish();

            assert.equal(result.code, 1, run.text());
            assert.equal(f.exists("unexpected.txt"), false);

            assert.deepEqual(run.statuses(), action === "tool"
                ? ["interrupted", "done", "done"]
                : ["interrupted", "skipped", "done"]);

            assert.equal(agent.requestSkip(request).ok, false);

            if (nativeInteraction) {
                assert.equal(run.inputs.length, 1);
                assert.equal((await run.inputs[0].capability.send("stale\n")).ok, false);
            }
        });
    }
}

test("Linux Agent section timeout cancels Bash before continuing", linuxOnly, async t => {
    const f = fixture(t);

    const run = f.start("agent", batch([
        '~~:section title="Timed process" timeout=3000 error=skip-section',
        ...bash("printf ready > ready.txt; sleep 12; printf bad > unexpected.txt"),
        "~~:echo MUST-BE-SKIPPED",
        '~~:section title="Recovery"',
        "~~:echo RECOVERED"
    ]), false);

    const result = await run.finish();

    assert.equal(result.code, 1, run.text());
    assert.equal(f.exists("ready.txt"), true, "Timed process never started");
    assert.equal(f.exists("unexpected.txt"), false);
    assert.equal(run.statuses().length, 3);
    assert.notEqual(run.statuses()[0], "done");
    assert.deepEqual(run.statuses().slice(1), ["skipped", "done"]);
    assert.match(run.text(), /timed out|timeout/i);
});

test("Repeated Stop cancels waiting Linux Shell and Agent processes and releases their locks", linuxOnly, async t => {
    const f = fixture(t);

    for (const mode of ["shell", "agent"]) {
        const script = [
            "printf 'WAITING> '",
            "IFS= read -r -t 12 answer",
            `printf bad > ${mode}-unexpected.txt`
        ].join("\n");

        const input = mode === "shell" ? script : batch([
            ...bash(script),
            "~~:echo MUST-NOT-RUN"
        ]);

        const run = f.start(mode, input);
        const capability = await run.prompt(0, "WAITING> ");

        assert.equal(run.module.stop().ok, true);

        run.module.stop();

        const result = await run.finish();

        assert.notEqual(result.code, 0, run.text());
        assert.equal(f.exists(`${mode}-unexpected.txt`), false);
        assert.equal((await capability.send("late\n")).ok, false);

        if (mode === "agent") {
            assert.equal(run.statuses().at(-1), "skipped");
        }

        const recovery = f.start(mode,
            mode === "shell" ? "printf 'RECOVERED\\n'" : batch(["~~:echo RECOVERED"]),
            false
        );

        assert.equal((await recovery.finish()).code, 0, recovery.text());
    }
});

test("Linux Agent local process termination respects the section error policy", linuxOnly, async t => {
    const f = fixture(t);

    const run = f.start("agent", batch([
        '~~:section title="Local termination" timeout=15000 error=continue-next-tool',
        ...bash([
            "printf 'TERMINATE> '",
            "IFS= read -r -t 12 answer",
            "printf bad > unexpected.txt"
        ].join("\n")),
        "~~:echo CONTINUED"
    ]));

    const capability = await run.prompt(0, "TERMINATE> ");
    const terminated = capability.terminate();

    assert.equal(terminated.ok, true, terminated.error);

    const result = await run.finish();

    assert.equal(result.code, 1, run.text());
    assert.equal(f.exists("unexpected.txt"), false);
    assert.deepEqual(run.statuses(), ["interrupted", "done"]);
    assert.equal((await capability.send("late\n")).ok, false);
});

test("Linux Agent Skip releases a genuinely paused section deadline", linuxOnly, async t => {
    const f = fixture(t);

    const run = f.start("agent", batch([
        '~~:section title="Interactive deadline" timeout=3000 error=stop',
        ...bash([
            "printf 'PAUSE> '",
            "IFS= read -r -t 12 answer",
            "printf bad > unexpected.txt"
        ].join("\n")),
        "~~:echo CONTINUED"
    ]));

    const capability = await run.prompt(0, "PAUSE> ");

    assert.equal(capability.pauseDeadline().ok, true);

    await run.until(
        () => run.snapshot()?.section?.deadline?.paused === true,
        "Section deadline did not pause"
    );

    await delay(3200);

    assert.equal(run.result, undefined, "Paused deadline expired");
    assert.equal(run.snapshot().section.deadline.paused, true);

    const accepted = agent.requestSkip(skipRequest(run, "tool"));

    assert.equal(accepted.ok, true, accepted.error);

    const result = await run.finish();

    assert.equal(result.code, 1, run.text());
    assert.equal(f.exists("unexpected.txt"), false);
    assert.deepEqual(run.statuses(), ["interrupted", "done"]);
    assert.equal((await capability.send("late\n")).ok, false);
});