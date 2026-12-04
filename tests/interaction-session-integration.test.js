const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const shell = require("../shell");
const agent = require("../agent");
const { START_MARKER, END_MARKER } = require("../agent/protocol");
const { createInteractionRun } = require("../shell/interaction-session");

const windowsOnly = { skip: process.platform !== "win32", timeout: 20000 };

function start(t, mode, input) {
    const module = mode === "shell" ? shell : agent;
    const owner = {};
    const events = [];

    let output = "";
    let processedOutput = "";
    let finished = false;
    let timedOut = false;
    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const interaction = createInteractionRun({
        owner, mode, cwd: os.tmpdir(),
        publish: event => events.push(event),
        stop: module.stop
    });

    const result = module.run({
        input,
        cwd: os.tmpdir(),
        nativeInteraction: true,
        onInputReady: interaction.attach,
        onOutput(text, metadata = {}) {
            if (!metadata.event && metadata.stream !== "diagnostic") {
                output += String(text ?? "");
                processedOutput += String(metadata.processedText ?? text ?? "");
            }
        },
        onExit(result) {
            interaction.finish();
            finished = true;
            resolveExit(result);
        }
    });

    assert.equal(result.ok, true, result.error);

    const watchdog = setTimeout(() => {
        timedOut = true;
        module.stop();
    }, 10000);

    t.after(async () => {
        clearTimeout(watchdog);

        if (!finished) {
            module.stop();
            await done;
        }

        interaction.finish();
    });

    async function until(predicate, description) {
        const deadline = Date.now() + 7000;

        while (!predicate()) {
            if (finished || Date.now() >= deadline) {
                assert.fail(`Did not observe ${description}.\n${JSON.stringify(events)}\n${output}`);
            }

            await sleep(20);
        }
    }

    async function finish() {
        const result = await done;

        clearTimeout(watchdog);

        assert.equal(timedOut, false, output);

        return result;
    }

    return {
        events, until, finish,
        latest: () => events.at(-1),
        operate: (id, action, value, echo = false) => interaction.operate(owner, { id, action, value, echo }),
        get output() { return output; },
        get processedOutput() { return processedOutput; }
    };
}

function pwsh(script) {
    return ["~~:pwsh", "```powershell", script, "```"];
}

function batch(lines) {
    return [START_MARKER, ...lines, END_MARKER].join("\n");
}

function nativeCommand(source) {
    const quote = value => "'" + value.replace(/'/g, "''") + "'";

    return `& ${quote(process.execPath)} -e ${quote(source)}`;
}

test("Interaction sessions deliver original Shell prompts and answers to the running process", windowsOnly, async t => {
    const source = [
        'const rl = require("node:readline").createInterface({input:process.stdin,terminal:false});',
        'let first = null;',
        'rl.on("line", line => {',
        'if (first === null) { first = Number(line); process.stderr.write("SECOND> "); return; }',
        'rl.close();',
        'process.stdout.write("RESULT="+(first+Number(line))+"\\n",()=>process.exit(0));',
        '});',
        'process.stdout.write("FIRST> ");'
    ].join(" ");

    const run = start(t, "shell", nativeCommand(source) + '; Write-Output "AFTER-CALCULATOR"');

    await run.until(() => run.latest()?.transcript.includes("FIRST>"), "first prompt");

    const id = run.latest().id;

    assert.equal(run.latest().identity.toolName, "shell");
    assert.deepEqual(await run.operate(id, "send", "19\r\n", true), { ok: true });

    await run.until(() => run.latest()?.transcript.includes("SECOND>"), "second prompt");

    assert.deepEqual(await run.operate(id, "send", "23\r\n", true), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.latest().type, "close");
    assert.equal(run.latest().id, id);
    assert.match(run.latest().transcript, /FIRST> 19\r\nSECOND> 23\r\nRESULT=42/);
    assert.match(run.latest().transcript, /AFTER-CALCULATOR/);
    assert.match(run.output, /RESULT=42/);
    assert.doesNotMatch(run.output, /FIRST> 19/);
    assert.doesNotMatch(run.output, /SECOND> 23/);
    assert.match(run.output, /FIRST> SECOND> RESULT=42/);
    assert.match(run.processedOutput, /FIRST> 19\r\nSECOND> 23\r\nRESULT=42/);
    assert.equal((await run.operate(id, "send", "late")).ok, false);
});

test("Agent records ordinary answers in Processed output and continues the batch", windowsOnly, async t => {
    const source = [
        'const rl = require("node:readline").createInterface({input:process.stdin,output:process.stdout,terminal:false});',
        'rl.question("Enter value: ", answer => {',
        'rl.close();',
        'process.stdout.write("ANSWER-RECEIVED\\n",()=>process.exit(0));',
        '});'
    ].join(" ");

    const run = start(t, "agent", batch([
        ...pwsh(nativeCommand(source)),
        "~~:echo AFTER-RECORDED-INPUT"
    ]));

    await run.until(() => run.latest()?.transcript.includes("Enter value: "), "native input prompt");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "send", "Grüße aus Österreich\r\n", true)).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /Enter value: ANSWER-RECEIVED/);
    assert.match(run.processedOutput, /Enter value: Grüße aus Österreich\r\nANSWER-RECEIVED/);
    assert.match(run.processedOutput, /AFTER-RECORDED-INPUT/);
    assert.match(run.latest().transcript, /Enter value: Grüße aus Österreich\r\nANSWER-RECEIVED/);
    assert.doesNotMatch(run.output, /Grüße aus Österreich/);
});

test("Agent separates interactive prompts without copying sensitive input into output", windowsOnly, async t => {
    const source = [
        'const rl = require("node:readline").createInterface({input:process.stdin,output:process.stdout,terminal:false});',
        'rl.question("Enter value: ", answer => {',
        'rl.close();',
        'process.stdout.write("ANSWER-RECEIVED\\n",()=>process.exit(0));',
        '});'
    ].join(" ");

    const run = start(t, "agent", batch([
        ...pwsh(nativeCommand(source)),
        "~~:echo AFTER-INTERACTION"
    ]));

    await run.until(() => run.latest()?.transcript.includes("Enter value: "), "native input prompt");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "send", "private-answer\r\n", false)).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /Enter value: ANSWER-RECEIVED/);
    assert.match(run.processedOutput, /Enter value: \r\nANSWER-RECEIVED/);
    assert.match(run.processedOutput, /AFTER-INTERACTION/);
    assert.doesNotMatch(run.output, /private-answer/);
    assert.doesNotMatch(run.processedOutput, /private-answer/);
    assert.doesNotMatch(run.latest().transcript, /private-answer/);
});

test("Native process confirmation is detected before input is submitted", windowsOnly, async t => {
    const source = [
        'const rl = require("node:readline").createInterface({input:process.stdin,output:process.stdout,terminal:false});',
        'rl.question("Proceed (Y/n)? ", answer => {',
        'rl.close();',
        'process.stdout.write("ANSWER="+answer+"\\n",()=>process.exit(0));',
        '});'
    ].join(" ");

    const run = start(t, "shell", nativeCommand(source) + '; Write-Output "AFTER-CONFIRMATION"');

    await run.until(() => run.latest()?.promptReason === "confirmation", "confirmation detection");

    const session = run.latest();

    assert.equal(session.active, true);
    assert.equal(session.inputOpen, true);
    assert.match(session.transcript, /Proceed \(Y\/n\)\?/);
    assert.doesNotMatch(session.transcript, /ANSWER=/);

    assert.equal((await run.operate(session.id, "send", "n\r\n", true)).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.latest().transcript, /Proceed \(Y\/n\)\? n\r\nANSWER=n/);
    assert.match(run.output, /AFTER-CONFIRMATION/);
});

test("Ordinary process inactivity does not produce an interaction notification", windowsOnly, async t => {
    const run = start(t, "shell", [
        'Write-Output "Compiling project..."',
        'Start-Sleep -Milliseconds 1200',
        'Write-Output "COMPILATION-COMPLETED"'
    ].join("\n"));

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.ok(run.events.some(event => event.type === "open"));
    assert.ok(run.events.every(event => event.promptReason === null));
    assert.equal(run.latest().type, "close");
    assert.match(run.latest().transcript, /COMPILATION-COMPLETED/);
});

test("Agent interaction snapshots bypass section output budgets", windowsOnly, async t => {
    const run = start(t, "agent", batch([
        '~~:section title="Hidden ordinary output" maxOutputChars=0',
        ...pwsh([
            '[Console]::Write("Enter UNBUDGETED-QUESTION> ")',
            '$answer = [Console]::ReadLine()',
            'Write-Output "UNBUDGETED-RESULT=$answer"'
        ].join("\n")),
        '~~:section title="Continuation"',
        "~~:echo CONTINUED-NORMALLY"
    ]));

    await run.until(
        () => run.latest()?.promptReason === "input-label" &&
            run.latest().transcript.includes("UNBUDGETED-QUESTION>"),
        "unbudgeted prompt detection"
    );

    const session = run.latest();

    assert.equal(session.identity.toolName, "pwsh");
    assert.equal(typeof session.identity.sectionId, "string");
    assert.equal(typeof session.identity.toolId, "string");
    assert.equal(typeof session.identity.cwd, "string");

    assert.deepEqual(await run.operate(session.id, "send", "42\r\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.latest().type, "close");
    assert.match(run.latest().transcript, /UNBUDGETED-QUESTION>/);
    assert.match(run.latest().transcript, /UNBUDGETED-RESULT=42/);

    assert.match(run.output, /UNBUDGETED-QUESTION>/);
    assert.match(run.output, /UNBUDGETED-RESULT=42/);
    assert.match(run.output, /CONTINUED-NORMALLY/);

    assert.doesNotMatch(run.processedOutput, /UNBUDGETED-QUESTION>/);
    assert.doesNotMatch(run.processedOutput, /UNBUDGETED-RESULT=42/);
    assert.match(run.processedOutput, /CONTINUED-NORMALLY/);
    assert.match(run.processedOutput, /Limited output/);
});

test("Successive Agent processes receive independently owned interaction sessions", windowsOnly, async t => {
    const run = start(t, "agent", batch([
        ...pwsh('[Console]::Write("FIRST-SESSION> "); $answer = [Console]::ReadLine(); Write-Output "FIRST=$answer"'),
        '~~:exec [Console]::Write("SECOND-SESSION> "); $answer = [Console]::ReadLine(); Write-Output "SECOND=$answer"'
    ]));

    await run.until(() => run.latest()?.transcript.includes("FIRST-SESSION>"), "first session");

    const first = run.latest();

    assert.equal((await run.operate(first.id, "send", "alpha\r\n")).ok, true);

    await run.until(() => run.latest()?.id !== first.id && run.latest()?.transcript.includes("SECOND-SESSION>"), "second session");

    const second = run.latest();

    assert.notEqual(first.id, second.id);
    assert.notEqual(first.identity.toolId, second.identity.toolId);

    for (const action of ["send", "end", "stop"]) {
        assert.equal((await run.operate(first.id, action, "stale")).ok, false);
    }

    assert.equal((await run.operate(second.id, "send", "beta\r\n")).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /FIRST=alpha/);
    assert.match(run.output, /SECOND=beta/);

    const closed = run.events.filter(event => event.type === "close");

    assert.equal(closed.length, 2);
    assert.equal(closed[0].id, first.id);
    assert.equal(closed[1].id, second.id);
    assert.match(closed[0].transcript, /FIRST=alpha/);
    assert.match(closed[1].transcript, /SECOND=beta/);
});

test("Interaction EOF keeps output observation active until natural exit", windowsOnly, async t => {
    const run = start(t, "shell", [
        '[Console]::Write("EOF-QUESTION> ")',
        '$answer = [Console]::In.ReadToEnd()',
        'Start-Sleep -Milliseconds 200',
        'Write-Output "RECEIVED=$($answer.Trim())"'
    ].join("\n"));

    await run.until(() => run.latest()?.transcript.includes("EOF-QUESTION>"), "EOF prompt");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "send", "Grüße\r\n")).ok, true);
    assert.equal((await run.operate(id, "end")).ok, true);

    assert.equal(run.latest().inputOpen, false);
    assert.equal(run.latest().active, true);
    assert.equal((await run.operate(id, "send", "late")).ok, false);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.latest().transcript, /RECEIVED=Grüße/);
    assert.equal(run.latest().type, "close");
});

test("Scoped Stop cancels the original Agent run rather than submitting EOF", windowsOnly, async t => {
    const run = start(t, "agent", batch([
        ...pwsh('[Console]::Write("STOP-SESSION> "); $null = [Console]::ReadLine(); Write-Output "UNEXPECTED-CONTINUATION"'),
        "~~:echo UNEXPECTED-NEXT-TOOL"
    ]));

    await run.until(() => run.latest()?.transcript.includes("STOP-SESSION>"), "waiting process");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "stop")).ok, true);
    assert.equal((await run.operate(id, "send", "late")).ok, false);

    await run.finish();

    assert.equal(run.latest().type, "close");
    assert.equal(run.latest().inputOpen, false);
    assert.doesNotMatch(run.latest().transcript, /UNEXPECTED-CONTINUATION/);
    assert.doesNotMatch(run.output, /UNEXPECTED-NEXT-TOOL\r?\n/);
});

const linuxOnly = { skip: process.platform !== "linux", timeout: 20000 };

function bash(script) {
    return ["~~:bash", "```bash", script, "```"];
}

test("Linux Shell interaction preserves partial prompts and locally echoed answers", linuxOnly, async t => {
    const run = start(t, "shell", [
        "printf 'FIRST> '",
        "IFS= read -r -t 8 first || exit 7",
        "printf 'SECOND> ' >&2",
        "IFS= read -r -t 8 second || exit 8",
        'printf "RESULT=%s\\n" "$((first + second))"',
        "printf 'AFTER-CALCULATOR\\n'"
    ].join("\n"));

    await run.until(() => run.latest()?.transcript.includes("FIRST> "), "first Bash prompt");

    const id = run.latest().id;

    assert.equal(run.latest().identity.toolName, "shell");
    assert.deepEqual(await run.operate(id, "send", "19\n", true), { ok: true });

    await run.until(() => run.latest()?.transcript.includes("SECOND> "), "second Bash prompt");

    assert.deepEqual(await run.operate(id, "send", "23\n", true), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.latest().type, "close");
    assert.equal(run.latest().id, id);
    assert.equal(run.latest().active, false);
    assert.equal(run.latest().inputOpen, false);

    assert.match(run.latest().transcript, /FIRST> 19\nSECOND> 23\nRESULT=42\nAFTER-CALCULATOR/);
    assert.match(run.output, /FIRST> SECOND> RESULT=42/);
    assert.match(run.processedOutput, /FIRST> 19\r?\nSECOND> 23\r?\nRESULT=42/);
    assert.doesNotMatch(run.output, /FIRST> 19|SECOND> 23/);

    assert.equal((await run.operate(id, "send", "late\n")).ok, false);
});

for (const echo of [true, false]) {
    test(`Linux Agent interaction preserves ${echo ? "visible" : "private"} input policy`, linuxOnly, async t => {
        const run = start(t, "agent", batch([
            ...bash([
                "printf 'Enter value: '",
                "IFS= read -r -t 8 answer || exit 7",
                'test -n "$answer" || exit 8',
                "printf 'ANSWER-RECEIVED\\n'"
            ].join("\n")),
            "~~:echo AFTER-INTERACTION"
        ]));

        await run.until(() => run.latest()?.transcript.includes("Enter value: "), "Bash input prompt");

        const session = run.latest();
        const answer = echo ? "Grüße aus Österreich" : "private-linux-answer";

        assert.equal(session.identity.toolName, "bash");
        assert.deepEqual(await run.operate(session.id, "send", answer + "\n", echo), { ok: true });

        const result = await run.finish();

        assert.equal(result.code, 0, run.output);
        assert.equal(run.latest().type, "close");
        assert.match(run.output, /Enter value: ANSWER-RECEIVED/);
        assert.match(run.processedOutput, /AFTER-INTERACTION/);
        assert.ok(!run.output.includes(answer));

        if (echo) {
            assert.match(run.processedOutput, /Enter value: Grüße aus Österreich\r?\nANSWER-RECEIVED/);
            assert.match(run.latest().transcript, /Enter value: Grüße aus Österreich\nANSWER-RECEIVED/);
        } else {
            assert.match(run.processedOutput, /Enter value: \r?\nANSWER-RECEIVED/);
            assert.ok(!run.processedOutput.includes(answer));
            assert.ok(!run.latest().transcript.includes(answer));
        }
    });
}

test("Linux Bash confirmation is detected before input submission", linuxOnly, async t => {
    const run = start(t, "shell", [
        "printf 'Proceed (Y/n)? ' >&2",
        "IFS= read -r -t 8 answer || exit 7",
        'printf "ANSWER=%s\\n" "$answer"',
        "printf 'AFTER-CONFIRMATION\\n'"
    ].join("\n"));

    await run.until(() => run.latest()?.promptReason === "confirmation", "Bash confirmation detection");

    const session = run.latest();

    assert.equal(session.active, true);
    assert.equal(session.inputOpen, true);
    assert.match(session.transcript, /Proceed \(Y\/n\)\?/);
    assert.doesNotMatch(session.transcript, /ANSWER=/);

    assert.deepEqual(await run.operate(session.id, "send", "n\n", true), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.latest().transcript, /Proceed \(Y\/n\)\? n\nANSWER=n\n/);
    assert.match(run.output, /AFTER-CONFIRMATION/);
});

test("Linux Agent interaction snapshots remain available outside section output budgets", linuxOnly, async t => {
    const run = start(t, "agent", batch([
        '~~:section title="Hidden ordinary output" maxOutputChars=0',
        ...bash([
            "printf 'Enter UNBUDGETED-QUESTION> '",
            "IFS= read -r -t 8 answer || exit 7",
            'printf "UNBUDGETED-RESULT=%s\\n" "$answer"'
        ].join("\n")),
        '~~:section title="Continuation"',
        "~~:echo CONTINUED-NORMALLY"
    ]));

    await run.until(
        () => run.latest()?.promptReason === "input-label" &&
            run.latest().transcript.includes("UNBUDGETED-QUESTION>"),
        "unbudgeted Bash prompt detection"
    );

    const session = run.latest();

    assert.equal(session.identity.toolName, "bash");
    assert.equal(typeof session.identity.sectionId, "string");
    assert.equal(typeof session.identity.toolId, "string");
    assert.equal(typeof session.identity.cwd, "string");

    assert.deepEqual(await run.operate(session.id, "send", "42\n"), { ok: true });

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.equal(run.latest().type, "close");
    assert.match(run.latest().transcript, /UNBUDGETED-QUESTION>/);
    assert.match(run.latest().transcript, /UNBUDGETED-RESULT=42/);
    assert.match(run.output, /UNBUDGETED-QUESTION>/);
    assert.match(run.output, /UNBUDGETED-RESULT=42/);
    assert.match(run.output, /CONTINUED-NORMALLY/);

    assert.doesNotMatch(run.processedOutput, /UNBUDGETED-QUESTION>/);
    assert.doesNotMatch(run.processedOutput, /UNBUDGETED-RESULT=42/);
    assert.match(run.processedOutput, /CONTINUED-NORMALLY/);
    assert.match(run.processedOutput, /Limited output/);
});

test("Linux Bash and exec interaction sessions reject stale operations", linuxOnly, async t => {
    const run = start(t, "agent", batch([
        ...bash('printf "FIRST-SESSION> "; IFS= read -r -t 8 answer || exit 7; printf "FIRST=%s\\n" "$answer"'),
        '~~:exec printf "SECOND-SESSION> " >&2; IFS= read -r -t 8 answer || exit 8; printf "SECOND=%s\\n" "$answer"'
    ]));

    await run.until(() => run.latest()?.transcript.includes("FIRST-SESSION>"), "first Bash session");

    const first = run.latest();

    assert.equal(first.identity.toolName, "bash");
    assert.equal((await run.operate(first.id, "send", "alpha\n")).ok, true);

    await run.until(
        () => run.latest()?.id !== first.id && run.latest()?.transcript.includes("SECOND-SESSION>"),
        "second exec session"
    );

    const second = run.latest();

    assert.equal(second.identity.toolName, "exec");
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.identity.toolId, second.identity.toolId);

    for (const action of ["send", "end", "stop", "terminate", "view"]) {
        assert.equal((await run.operate(first.id, action, "stale")).ok, false);
    }

    assert.equal((await run.operate(second.id, "send", "beta\n")).ok, true);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.output, /FIRST=alpha\n/);
    assert.match(run.output, /SECOND=beta\n/);

    const closed = run.events.filter(event => event.type === "close");

    assert.equal(closed.length, 2);
    assert.equal(closed[0].id, first.id);
    assert.equal(closed[1].id, second.id);
    assert.match(closed[0].transcript, /FIRST=alpha\n/);
    assert.match(closed[1].transcript, /SECOND=beta\n/);

    assert.doesNotMatch(closed[0].transcript, /SECOND=beta/);
    assert.doesNotMatch(closed[1].transcript, /FIRST=alpha/);
});

test("Linux interaction EOF closes input without losing subsequent output", linuxOnly, async t => {
    const run = start(t, "shell", [
        "printf 'EOF-QUESTION> '",
        "answer=$(cat)",
        "sleep 0.3",
        'printf "RECEIVED=%s\\n" "$answer"'
    ].join("\n"));

    await run.until(() => run.latest()?.transcript.includes("EOF-QUESTION>"), "Bash EOF prompt");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "send", "Grüße\n")).ok, true);
    assert.equal((await run.operate(id, "end")).ok, true);

    assert.equal(run.latest().inputOpen, false);
    assert.equal(run.latest().active, true);
    assert.equal((await run.operate(id, "send", "late\n")).ok, false);

    const result = await run.finish();

    assert.equal(result.code, 0, run.output);
    assert.match(run.latest().transcript, /RECEIVED=Grüße\n/);
    assert.equal(run.latest().type, "close");
});

test("Linux interaction Stop cancels the original Agent run", linuxOnly, async t => {
    const run = start(t, "agent", batch([
        ...bash([
            "printf 'STOP-SESSION> '",
            "IFS= read -r -t 8 answer",
            "printf 'UNEXPECTED-CONTINUATION\\n'"
        ].join("\n")),
        "~~:echo UNEXPECTED-NEXT-TOOL"
    ]));

    await run.until(() => run.latest()?.transcript.includes("STOP-SESSION>"), "waiting Bash session");

    const id = run.latest().id;

    assert.equal((await run.operate(id, "stop")).ok, true);
    assert.equal((await run.operate(id, "send", "late\n")).ok, false);

    const result = await run.finish();

    assert.equal(result.signal, "stopped");
    assert.equal(run.latest().type, "close");
    assert.equal(run.latest().inputOpen, false);
    assert.doesNotMatch(run.latest().transcript, /UNEXPECTED-CONTINUATION/);
    assert.doesNotMatch(run.output, /UNEXPECTED-NEXT-TOOL\r?\n/);
});