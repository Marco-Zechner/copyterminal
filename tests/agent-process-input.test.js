const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const agent = require("../agent");
const { START_MARKER, END_MARKER } = require("../agent/protocol");

const windowsOnly = {
    skip: process.platform !== "win32",
    timeout: 20000
};

function pwsh(script) {
    return ["~~:pwsh", "```powershell", script, "```"];
}

function startBatch(t, lines, { enabled = true, nativeInteraction = false } = {}) {
    let output = "";
    let finished = false;
    let result = null;
    let resolveExit;
    let timedOut = false;

    const capabilities = [];
    const events = [];

    const done = new Promise(resolve => {
        resolveExit = resolve;
    });

    const options = {
        input: [START_MARKER, ...lines, END_MARKER].join("\n"),
        cwd: os.tmpdir(),
        nativeInteraction,
        onOutput(text, metadata = {}) {
            if (metadata.event) {
                events.push(metadata);
                return;
            }

            if (metadata.stream !== "diagnostic") {
                output += String(text ?? "");
            }
        },
        onExit(value) {
            result = value;
            finished = true;
            resolveExit(value);
        }
    };

    if (enabled) {
        options.onInputReady = (capability, identity) => {
            capabilities.push({ capability, identity });
        };
    }

    const started = agent.run(options);

    assert.equal(started.ok, true, started.error);

    const watchdog = setTimeout(() => {
        timedOut = true;
        agent.stop();
    }, 10000);

    t.after(async () => {
        clearTimeout(watchdog);

        if (!finished) {
            agent.stop();
            await done;
        }
    });

    async function until(predicate, description) {
        const deadline = Date.now() + 7000;

        while (!predicate()) {
            if (finished || Date.now() >= deadline) {
                assert.fail(`Did not observe ${description}.\n${output}`);
            }

            await sleep(20);
        }
    }

    async function finish() {
        const value = await done;

        clearTimeout(watchdog);
        assert.equal(timedOut, false, output);

        return value;
    }

    return {
        capabilities,
        events,
        until,
        finish,
        get output() { return output; },
        get result() { return result; }
    };
}

function assertIdentity(record, toolName) {
    assert.ok(record);
    assert.equal(Object.isFrozen(record.capability), true);
    assert.equal(Object.isFrozen(record.identity), true);
    assert.equal(record.identity.toolName, toolName);
    assert.equal(typeof record.identity.toolId, "string");
    assert.equal(typeof record.identity.sectionId, "string");
    assert.ok(record.identity.toolId.length > 0);
    assert.ok(record.identity.sectionId.length > 0);
}

test("Native interactive Agent batch streams partial prompts and resumes subsequent tools", windowsOnly, async t => {
    const quote = value => "'" + value.replace(/'/g, "''") + "'";

    const source = [
        'const rl = require("node:readline").createInterface({input:process.stdin,terminal:false});',
        'let first = null;',
        'rl.on("line", line => {',
        'if (first === null) { first = Number(line); process.stderr.write("SECOND-NATIVE> "); return; }',
        'rl.close();',
        'process.stdout.write("NATIVE-RESULT="+(first+Number(line))+"\\n",()=>process.exit(0));',
        '});',
        'process.stdout.write("FIRST-NATIVE> ");'
    ].join(" ");

    const run = startBatch(t, [
        '~~:section title="Native calculator"',
        ...pwsh([
            `& ${quote(process.execPath)} -e ${quote(source)}`,
            'Write-Output "NATIVE-SCRIPT-CONTINUED"'
        ].join("\n")),
        "~~:echo NATIVE-BATCH-CONTINUED",
        "~~:git --version"
    ], { nativeInteraction: true });

    await run.until(() => run.capabilities.length === 1 && run.output.includes("FIRST-NATIVE>"), "first native prompt");

    const record = run.capabilities[0];
    assertIdentity(record, "pwsh");

    assert.deepEqual(await record.capability.send("19\r\n"), { ok: true });

    await run.until(() => run.output.includes("SECOND-NATIVE>"), "second native prompt");

    assert.deepEqual(await record.capability.send("23\r\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /NATIVE-RESULT=42/);
    assert.match(run.output, /NATIVE-SCRIPT-CONTINUED\r?\n/);
    assert.match(run.output, /NATIVE-BATCH-CONTINUED\r?\n/);
    assert.match(run.output, /git version \d+\.\d+/i);
    assert.equal(run.capabilities.length, 1);
    assert.equal((await record.capability.send("stale")).ok, false);
});

function waitingNativeCommand(prompt) {
    const quote = value => "'" + value.replace(/'/g, "''") + "'";
    const source = `process.stdout.write(${JSON.stringify(prompt)}); process.stdin.resume();`;

    return `& ${quote(process.execPath)} -e ${quote(source)}`;
}

test("Agent Stop cancels a waiting native interactive process", windowsOnly, async t => {
    const run = startBatch(t, [
        ...pwsh([
            waitingNativeCommand("NATIVE-STOP> "),
            'Write-Output "UNEXPECTED-CONTINUATION"'
        ].join("\n")),
        "~~:echo UNEXPECTED-NEXT-TOOL"
    ], { nativeInteraction: true });

    await run.until(() => run.capabilities.length === 1 && run.output.includes("NATIVE-STOP>"), "waiting native process");

    const { capability } = run.capabilities[0];

    assert.equal(agent.stop().ok, true);
    assert.equal((await capability.send("late\r\n")).ok, false);
    assert.equal((await capability.end()).ok, false);

    await run.finish();

    assert.equal(run.events.filter(event => event.event === "tool-start").length, 1);
    assert.doesNotMatch(run.output, /UNEXPECTED-CONTINUATION\r?\n/);
    assert.equal((await capability.send("stale")).ok, false);
});

test("Native interactive processes obey section deadlines and recovery policies", windowsOnly, async t => {
    const run = startBatch(t, [
        '~~:section title="Waiting native process" timeout=5000 error=skip-section',
        ...pwsh(waitingNativeCommand("NATIVE-TIMEOUT> ")),
        "~~:echo UNEXPECTED-SAME-SECTION",
        '~~:section title="Recovery"',
        "~~:echo RECOVERED-AFTER-NATIVE-TIMEOUT"
    ], { nativeInteraction: true });

    await run.until(() => run.capabilities.length === 1 && run.output.includes("NATIVE-TIMEOUT>"), "native timeout prompt");

    const { capability } = run.capabilities[0];

    await run.finish();

    assert.equal(run.events.filter(event => event.event === "tool-start").length, 2);
    assert.match(run.output, /RECOVERED-AFTER-NATIVE-TIMEOUT\r?\n/);
    assert.equal((await capability.send("late")).ok, false);
    assert.equal((await capability.end()).ok, false);
});

test("Agent routes two input exchanges through the original pwsh execution", windowsOnly, async t => {
    const run = startBatch(t, [
        '~~:section title="Calculator"',
        ...pwsh([
            '[Console]::WriteLine("FIRST-QUESTION>")',
            '$first = [Console]::ReadLine()',
            '[Console]::WriteLine("SECOND-QUESTION>")',
            '$second = [Console]::ReadLine()',
            'Write-Output "CALCULATED=$([int]$first + [int]$second)"',
            'Write-Output "ORIGINAL-SCRIPT-CONTINUED"'
        ].join("\n")),
        "~~:echo BATCH-CONTINUED"
    ]);

    await run.until(() => run.capabilities.length === 1 && run.output.includes("FIRST-QUESTION>"), "first prompt");

    const record = run.capabilities[0];
    assertIdentity(record, "pwsh");

    assert.deepEqual(await record.capability.send("19\r\n"), { ok: true });

    await run.until(() => run.output.includes("SECOND-QUESTION>"), "second prompt");

    assert.deepEqual(await record.capability.send("23\r\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.capabilities.length, 1);
    assert.match(run.output, /CALCULATED=42/);
    assert.match(run.output, /ORIGINAL-SCRIPT-CONTINUED\r?\n/);
    assert.match(run.output, /BATCH-CONTINUED\r?\n/);
    assert.equal((await record.capability.send("stale")).ok, false);
    assert.equal((await record.capability.end()).ok, false);
});

test("Successive Agent process tools receive different input identities", windowsOnly, async t => {
    const run = startBatch(t, [
        '~~:section title="First process"',
        ...pwsh([
            '[Console]::WriteLine("FIRST-PROCESS>")',
            '$answer = [Console]::ReadLine()',
            'Write-Output "FIRST-ANSWER=$answer"'
        ].join("\n")),
        '~~:section title="Second process"',
        '~~:exec [Console]::WriteLine("SECOND-PROCESS>"); $answer = [Console]::ReadLine(); Write-Output "SECOND-ANSWER=$answer"',
        "~~:echo BOTH-PROCESSES-FINISHED"
    ]);

    await run.until(() => run.capabilities.length === 1 && run.output.includes("FIRST-PROCESS>"), "first process");

    const first = run.capabilities[0];

    assertIdentity(first, "pwsh");
    assert.deepEqual(await first.capability.send("alpha\r\n"), { ok: true });

    await run.until(() => run.capabilities.length === 2 && run.output.includes("SECOND-PROCESS>"), "second process");

    const second = run.capabilities[1];

    assertIdentity(second, "exec");

    assert.notEqual(first.identity.toolId, second.identity.toolId);
    assert.notEqual(first.identity.sectionId, second.identity.sectionId);

    assert.equal((await first.capability.send("WRONG-PROCESS\r\n")).ok, false);
    assert.equal((await first.capability.end()).ok, false);

    assert.deepEqual(await second.capability.send("beta\r\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /FIRST-ANSWER=alpha\r?\n/);
    assert.match(run.output, /SECOND-ANSWER=beta\r?\n/);
    assert.match(run.output, /BOTH-PROCESSES-FINISHED\r?\n/);
    assert.doesNotMatch(run.output, /SECOND-ANSWER=WRONG-PROCESS/);

    assert.equal((await second.capability.send("stale")).ok, false);
});

test("Agent input supports explicit EOF without ending the entire batch", windowsOnly, async t => {
    const run = startBatch(t, [
        ...pwsh([
            '[Console]::WriteLine("EOF-QUESTION>")',
            '$answer = [Console]::In.ReadToEnd()',
            'Write-Output "RECEIVED=$($answer.Trim())"'
        ].join("\n")),
        "~~:echo AFTER-EOF"
    ]);

    await run.until(() => run.capabilities.length === 1 && run.output.includes("EOF-QUESTION>"), "EOF prompt");

    const { capability } = run.capabilities[0];

    assert.deepEqual(await capability.send("Grüße\r\n"), { ok: true });
    assert.deepEqual(await capability.end(), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /RECEIVED=Grüße\r?\n/);
    assert.match(run.output, /AFTER-EOF\r?\n/);
    assert.equal((await capability.send("too late")).ok, false);
});

test("Agent Stop revokes input access and prevents subsequent tools", windowsOnly, async t => {
    const run = startBatch(t, [
        ...pwsh([
            '[Console]::WriteLine("STOP-QUESTION>")',
            '$null = [Console]::ReadLine()',
            'Write-Output "UNEXPECTED-CONTINUATION"'
        ].join("\n")),
        "~~:echo UNEXPECTED-NEXT-TOOL"
    ]);

    await run.until(() => run.capabilities.length === 1 && run.output.includes("STOP-QUESTION>"), "waiting process");

    const { capability } = run.capabilities[0];

    assert.equal(agent.stop().ok, true);
    assert.equal((await capability.send("late\r\n")).ok, false);
    assert.equal((await capability.end()).ok, false);

    await run.finish();

    assert.equal(run.events.filter(event => event.event === "tool-start").length, 1);
    assert.doesNotMatch(run.output, /UNEXPECTED-CONTINUATION\r?\n/);
    assert.equal((await capability.send("later")).ok, false);
});

test("Section deadlines revoke input and allow the next section to run", windowsOnly, async t => {
    const run = startBatch(t, [
        '~~:section title="Waiting process" timeout=3000 error=skip-section',
        ...pwsh([
            '[Console]::WriteLine("TIMEOUT-QUESTION>")',
            '$null = [Console]::ReadLine()'
        ].join("\n")),
        "~~:echo UNEXPECTED-SAME-SECTION",
        '~~:section title="Recovery"',
        "~~:echo RECOVERED-AFTER-TIMEOUT"
    ]);

    await run.until(() => run.capabilities.length === 1, "input capability");

    const { capability } = run.capabilities[0];

    await run.finish();

    assert.match(run.output, /RECOVERED-AFTER-TIMEOUT\r?\n/);
    assert.equal(run.events.filter(event => event.event === "tool-start").length, 2);
    assert.equal((await capability.send("late")).ok, false);
    assert.equal((await capability.end()).ok, false);
});

test("Ordinary Agent batches continue closing stdin immediately", windowsOnly, async t => {
    const run = startBatch(t, [
        ...pwsh('$answer = [Console]::ReadLine(); if ($null -eq $answer) { "PWSH-EXPECTED-EOF" }'),
        '~~:exec $answer = [Console]::ReadLine(); if ($null -eq $answer) { "EXEC-EXPECTED-EOF" }',
        "~~:echo ORDINARY-BATCH-FINISHED"
    ], { enabled: false });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.capabilities.length, 0);
    assert.match(run.output, /PWSH-EXPECTED-EOF\r?\n/);
    assert.match(run.output, /EXEC-EXPECTED-EOF\r?\n/);
    assert.match(run.output, /ORDINARY-BATCH-FINISHED\r?\n/);
});

test("Enabling Agent interaction does not expose capabilities for Git or file tools", windowsOnly, async t => {
    const run = startBatch(t, [
        "~~:echo ORDINARY-TOOL",
        "~~:git --version"
    ]);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.capabilities.length, 0);
    assert.match(run.output, /git version \d+\.\d+/i);
});

test("Agent process input preserves nonterminating PowerShell error detection", windowsOnly, async t => {
    const run = startBatch(t, [
        ...pwsh([
            '[Console]::WriteLine("ERROR-QUESTION>")',
            '$null = [Console]::ReadLine()',
            'Write-Error "INTERACTIVE-ERROR"',
            'Write-Output "SCRIPT-STILL-CONTINUED"'
        ].join("\n")),
        "~~:echo UNEXPECTED-NEXT-TOOL"
    ]);

    await run.until(() => run.capabilities.length === 1 && run.output.includes("ERROR-QUESTION>"), "error prompt");

    const { capability } = run.capabilities[0];

    assert.deepEqual(await capability.send("continue\r\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 1, run.output);
    assert.match(run.output, /INTERACTIVE-ERROR/);
    assert.match(run.output, /SCRIPT-STILL-CONTINUED\r?\n/);
    assert.equal(run.events.filter(event => event.event === "tool-start").length, 1);
    assert.equal((await capability.send("late")).ok, false);
});