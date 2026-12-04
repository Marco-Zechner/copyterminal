const { app } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const agent = require("../../agent");
const shell = require("../../shell");
const exec = require("../../agent/tools/exec");
const { getRuntimeInfo } = require("../../shell/command-runtime");
const { validateBashExec } = require("../../shell/bash-exec-preflight");

const profile = process.env.COPYTERMINAL_ELECTRON_BACKEND_TEST_PROFILE;

assert.ok(profile && path.isAbsolute(profile));
assert.equal(process.platform, "linux");

app.setPath("userData", profile);

const cwd = fs.mkdtempSync(path.join(profile, "execution-"));
const restriction = /Direct ripgrep invocations are not allowed in exec/i;

function batch(lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

function bounded(promise, message, timeout = 10000) {
    return Promise.race([
        promise,
        delay(timeout, null, { ref: false }).then(() => {
            throw new Error(message);
        })
    ]);
}

function start(module, input, nativeInteraction = false) {
    const frames = [];
    const events = [];
    const inputs = [];

    let resolve;
    const completion = new Promise(done => { resolve = done; });

    const started = module.run({
        cwd, input, nativeInteraction,
        runtimeInfo: getRuntimeInfo(),

        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else frames.push(text);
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

        onExit: resolve
    });

    assert.equal(started.ok, true, started.error);

    const output = () => frames.join("");

    return {
        inputs, output,

        async prompt(text) {
            const deadline = Date.now() + 5000;

            while (Date.now() < deadline) {
                const record = inputs.find(item => item.output.includes(text));

                if (record) return record;

                await delay(10);
            }

            throw new Error(`Missing prompt: ${text}\n${output()}`);
        },

        async finish() {
            const result = await bounded(completion, "Electron execution did not settle");

            assert.equal(module.getExecutionSnapshot(), null);

            return {
                ...result,
                output: output(),
                statuses: events.filter(event => event.event === "tool-end").map(event => event.status)
            };
        }
    };
}

function directContext() {
    return {
        cwd, nativeInteraction: false,
        signal: AbortSignal.timeout(10000),
        onOutput() {}
    };
}

async function main() {
    assert.equal(process.type, "browser");
    assert.ok(process.versions.electron);

    console.log("Electron:", process.versions.electron);
    console.log("Embedded Node:", process.versions.node);

    const runtime = getRuntimeInfo();

    assert.equal(runtime.ok, true, runtime.error);
    assert.equal(runtime.name, "bash");

    await validateBashExec("printf hello");
    await assert.rejects(validateBashExec("rg hello ."), restriction);

    console.log("PASS: Bash validation worker runs inside Electron");

    const normal = start(agent, batch([
        "~~:exec printf 'ELECTRON_EXEC_OK\\n'",
        "~~:echo ELECTRON_AGENT_OK"
    ]));

    const normalResult = await normal.finish();

    assert.equal(normalResult.code, 0, normalResult.output);
    assert.deepEqual(normalResult.statuses, ["done", "done"]);
    assert.match(normalResult.output, /ELECTRON_EXEC_OK/);
    assert.match(normalResult.output, /ELECTRON_AGENT_OK/);
    assert.match(normalResult.output, /runtime: bash/);

    console.log("PASS: Agent exec executes native Bash inside Electron");

    const rejected = start(agent, batch([
        "~~:section error=continue-next-tool",
        "~~:exec printf bad > unexpected.txt; rg hello .",
        "~~:echo RECOVERED"
    ]));

    const rejectedResult = await rejected.finish();

    assert.equal(rejectedResult.code, 1, rejectedResult.output);
    assert.deepEqual(rejectedResult.statuses, ["failed", "done"]);
    assert.match(rejectedResult.output, restriction);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

    console.log("PASS: Agent rejects ripgrep before execution inside Electron");

    const interactive = start(agent, batch([
        "~~:bash",
        "```bash",
        "printf 'ELECTRON-PROMPT> ' >&2",
        "IFS= read -r -t 8 answer || exit 7",
        'printf "%s\\n" "$answer" > answer.txt',
        "```",
        "~~:echo AFTER-INPUT"
    ]), true);

    const record = await interactive.prompt("ELECTRON-PROMPT> ");

    assert.equal(record.identity.toolName, "bash");
    assert.equal((await record.capability.send("Electron answer\n")).ok, true);

    const interactiveResult = await interactive.finish();

    assert.equal(interactiveResult.code, 0, interactiveResult.output);
    assert.deepEqual(interactiveResult.statuses, ["done", "done"]);
    assert.equal(fs.readFileSync(path.join(cwd, "answer.txt"), "utf8"), "Electron answer\n");
    assert.equal((await record.capability.send("stale\n")).ok, false);

    console.log("PASS: Native interactive Bash retains exact input ownership inside Electron");

    const pending = exec.run(
        "printf bad > cancelled.txt",
        directContext()
    );

    assert.equal(exec.stop().ok, true);

    const cancelled = await bounded(pending, "Cancelled validator did not settle");

    assert.equal(cancelled.ok, false);
    assert.match(cancelled.error, /cancelled/i);
    assert.equal(fs.existsSync(path.join(cwd, "cancelled.txt")), false);

    const recovery = await exec.run("true", directContext());

    assert.equal(recovery.ok, true, recovery.error);

    console.log("PASS: Electron validation cancellation releases the exec lock");

    const shellRun = start(shell, [
        "printf 'ELECTRON_SHELL_OK\\n'",
        "printf 'ordinary stderr\\n' >&2",
        "exit 0"
    ].join("\n"));

    const shellResult = await shellRun.finish();

    assert.equal(shellResult.code, 0, shellResult.output);
    assert.match(shellResult.output, /ELECTRON_SHELL_OK/);
    assert.match(shellResult.output, /ordinary stderr/);

    console.log("PASS: Shell executes native Bash inside Electron");

    console.log("LINUX_ELECTRON_BACKEND_TESTS_PASSED=6");
}

app.whenReady().then(main).then(() => {
    app.exit(0);
}).catch(error => {
    console.error(error);

    agent.stop();
    shell.stop();
    exec.stop();

    app.exit(1);
});