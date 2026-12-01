const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");

const shell = require("../shell");
const { createProcessTool } = require("../agent/tools/process-tool");
const { success } = require("../agent/tools/tool-result");

const windowsOnly = {
    skip: process.platform !== "win32",
    timeout: 20000
};

const calculator = [
    '[Console]::Write("FIRST> ")',
    '$first = [Console]::ReadLine()',
    'if ($null -eq $first) { throw "Unexpected EOF" }',
    '[Console]::Write("SECOND> ")',
    '$second = [Console]::ReadLine()',
    'if ($null -eq $second) { throw "Unexpected EOF" }',
    'Write-Output "RESULT=$([int]$first + [int]$second)"',
    'Write-Output "AFTER-INTERACTION"'
].join("\n");

function quote(value) {
    return "'" + value.replace(/'/g, "''") + "'";
}

const native = "& " + quote(process.execPath);

const nativeCalculator = [
    'const rl = require("node:readline").createInterface({input:process.stdin,terminal:false});',
    'let first = null;',
    'rl.on("line", line => {',
    'if (first === null) { first = Number(line); console.log("SECOND>"); return; }',
    'rl.close();',
    'process.stdout.write("RESULT="+(first+Number(line))+"\\n",()=>process.exit(0));',
    '});',
    'console.log("FIRST>");'
].join(" ");

function interaction(script, runner, stop, actions, { enabled = true, nativeInteraction = false } = {}) {
    let output = "";
    let diagnostics = "";
    let input = null;
    let next = 0;
    let queue = Promise.resolve();
    let timedOut = false;

    const results = [];

    function onOutput(text, metadata = {}) {
        if (metadata.stream === "diagnostic") {
            diagnostics += text;
            return;
        }

        output += text;

        while (next < actions.length && output.includes(actions[next].prompt)) {
            const action = actions[next++];

            queue = queue.then(async () => {
                if (action.stop) {
                    results.push(stop());
                    return;
                }

                if (action.value !== undefined) {
                    results.push(await input.send(action.value));
                }

                if (action.end) {
                    results.push(await input.end());
                }
            });
        }
    }

    const options = {
        cwd: os.tmpdir(),
        onOutput,
        nativeInteraction,
        ...(enabled ? { onInputReady: capability => { input = capability; } } : {})
    };

    const watchdog = setTimeout(() => {
        timedOut = true;
        stop();
    }, 10000);

    return (async () => {
        try {
            const result = await runner(script, options);

            await queue;

            assert.equal(timedOut, false, output);

            return { result, output, diagnostics, input, results, actionsExecuted: next };
        } finally {
            clearTimeout(watchdog);
        }
    })();
}

function runShell(script, options) {
    return new Promise((resolve, reject) => {
        const started = shell.run({ input: script, ...options, onExit: resolve });

        if (!started.ok) {
            reject(new Error(started.error));
        }
    });
}

const answers = [
    { prompt: "FIRST>", value: "19\r\n" },
    { prompt: "SECOND>", value: "23\r\n" }
];

function assertCalculator(run) {
    assert.equal(run.actionsExecuted, 2, run.output);
    assert.deepEqual(run.results, [{ ok: true }, { ok: true }]);
    assert.ok(run.output.includes("RESULT=42"), run.output);
    assert.ok(run.output.includes("AFTER-INTERACTION"), run.output);
}

test("Shell supports two partial PowerShell prompts and natural continuation", windowsOnly, async () => {
    const run = await interaction(calculator, runShell, shell.stop, answers);

    assert.equal(run.result.code, 0, run.output);
    assertCalculator(run);
    assert.equal((await run.input.send("stale")).ok, false);
});

test("Shell supports two native input exchanges with newline prompts", windowsOnly, async () => {
    const script = `${native} -e ${quote(nativeCalculator)}; Write-Output 'AFTER-INTERACTION'`;

    const run = await interaction(script, runShell, shell.stop, answers);

    assert.equal(run.result.code, 0, run.output);
    assertCalculator(run);
});

test("Agent process tool supports bidirectional input and script continuation", windowsOnly, async () => {
    const tool = createProcessTool("pwsh");

    const run = await interaction(calculator, tool.run, tool.stop, answers);

    assert.deepEqual(run.result, success(undefined, 0));
    assertCalculator(run);
    assert.equal((await run.input.send("stale")).ok, false);
});

test("Explicit EOF allows a waiting script to continue", windowsOnly, async () => {
    const script = [
        '[Console]::Write("EOF> ")',
        '$answer = [Console]::In.ReadToEnd()',
        'Write-Output "RECEIVED=$($answer.Trim())"',
        'Write-Output "AFTER-INTERACTION"'
    ].join("\n");

    const run = await interaction(script, runShell, shell.stop, [
        { prompt: "EOF>", value: "Grüße\r\n", end: true }
    ]);

    assert.equal(run.result.code, 0, run.output);
    assert.deepEqual(run.results, [{ ok: true }, { ok: true }]);
    assert.ok(run.output.includes("RECEIVED=Grüße"), run.output);
    assert.ok(run.output.includes("AFTER-INTERACTION"), run.output);
    assert.equal((await run.input.send("late")).ok, false);
});

test("Ordinary Shell executions still receive immediate EOF", windowsOnly, async () => {
    const run = await interaction(
        '$answer = [Console]::ReadLine(); if ($null -eq $answer) { "EXPECTED_EOF" }',
        runShell, shell.stop, [], { enabled: false }
    );

    assert.equal(run.result.code, 0, run.output);
    assert.ok(run.output.includes("EXPECTED_EOF"), run.output);
    assert.equal(run.input, null);
});

test("Ordinary Agent process tools still receive immediate EOF", windowsOnly, async () => {
    const tool = createProcessTool("exec");

    const run = await interaction(
        '$answer = [Console]::ReadLine(); if ($null -eq $answer) { "EXPECTED_EOF" }',
        tool.run, tool.stop, [], { enabled: false }
    );

    assert.deepEqual(run.result, success(undefined, 0));
    assert.ok(run.output.includes("EXPECTED_EOF"), run.output);
    assert.equal(run.input, null);
});

test("Stopping a waiting Shell process invalidates its input capability", windowsOnly, async () => {
    const run = await interaction(
        '[Console]::Write("WAITING> "); [Console]::ReadLine()',
        runShell, shell.stop, [{ prompt: "WAITING>", stop: true }]
    );

    assert.equal(run.actionsExecuted, 1);
    assert.equal(run.results[0].ok, true);
    assert.equal((await run.input.send("late")).ok, false);

    const next = await interaction('Write-Output "NEXT-RUN"', runShell, shell.stop, []);

    assert.equal(next.result.code, 0, next.output);
    assert.ok(next.output.includes("NEXT-RUN"), next.output);
    assert.equal((await run.input.send("stale")).ok, false);
});

test("Input capability preserves existing PowerShell error detection", windowsOnly, async () => {
    const run = await interaction(
        'Write-Error "EXPECTED-ERROR"; Write-Output "CONTINUED"',
        runShell, shell.stop, []
    );

    assert.equal(run.result.code, 1, run.output);
    assert.ok(run.output.includes("EXPECTED-ERROR"), run.output);
    assert.ok(run.output.includes("CONTINUED"), run.output);
});

const partialNativeCalculator = nativeCalculator
    .replace('console.log("FIRST>");', 'process.stdout.write("FIRST> ");')
    .replace('console.log("SECOND>");', 'process.stdout.write("SECOND> ");');

test("Native interactive Shell Stop revokes input and releases execution", windowsOnly, async () => {
    const source = 'process.stdout.write("NATIVE-WAITING> ");process.stdin.resume();';
    const script = `${native} -e ${quote(source)}; Write-Output 'UNEXPECTED-CONTINUATION'`;

    const run = await interaction(script, runShell, shell.stop, [
        { prompt: "NATIVE-WAITING>", stop: true }
    ], { nativeInteraction: true });

    assert.equal(run.actionsExecuted, 1);
    assert.equal(run.results[0].ok, true);
    assert.doesNotMatch(run.output, /UNEXPECTED-CONTINUATION/);
    assert.equal((await run.input.send("late")).ok, false);
    assert.equal((await run.input.end()).ok, false);

    const next = await interaction('Write-Output "NEXT-NATIVE-RUN"', runShell, shell.stop, [], {
        nativeInteraction: true
    });

    assert.equal(next.result.code, 0, next.output);
    assert.match(next.output, /NEXT-NATIVE-RUN/);
    assert.equal((await run.input.send("stale")).ok, false);
});

test("Native interactive errors remain structured after unterminated stderr", windowsOnly, async () => {
    const script = [
        '[Console]::Error.Write("ERROR-PROMPT> ")',
        '$answer = [Console]::ReadLine()',
        'if ($answer -ne "fail") { throw "Unexpected answer" }',
        'Write-Error "NATIVE-STRUCTURED-ERROR"',
        'Write-Output "UNEXPECTED-CONTINUATION"'
    ].join("\n");

    const run = await interaction(script, runShell, shell.stop, [
        { prompt: "ERROR-PROMPT>", value: "fail\r\n" }
    ], { nativeInteraction: true });

    assert.equal(run.actionsExecuted, 1);
    assert.deepEqual(run.results, [{ ok: true }]);
    assert.equal(run.result.code, 1, run.output);
    assert.match(run.output, /NATIVE-STRUCTURED-ERROR/);
    assert.match(run.diagnostics, /NATIVE-STRUCTURED-ERROR/);
    assert.doesNotMatch(run.output, /UNEXPECTED-CONTINUATION/);
    assert.equal((await run.input.send("late")).ok, false);
});

test("Native interactive Shell receives partial native stdout prompts", windowsOnly, async () => {
    const script = `${native} -e ${quote(partialNativeCalculator)}; Write-Output 'AFTER-INTERACTION'`;

    const run = await interaction(script, runShell, shell.stop, answers, {
        nativeInteraction: true
    });

    assert.equal(run.result.code, 0, run.output);
    assertCalculator(run);
});

test("Native interactive Shell receives partial native stderr prompts", windowsOnly, async () => {
    const calculatorSource = partialNativeCalculator
        .replace('process.stdout.write("FIRST> ");', 'process.stderr.write("FIRST> ");')
        .replace('process.stdout.write("SECOND> ");', 'process.stderr.write("SECOND> ");');

    const script = `${native} -e ${quote(calculatorSource)}; Write-Output 'AFTER-INTERACTION'`;

    const run = await interaction(script, runShell, shell.stop, answers, {
        nativeInteraction: true
    });

    assert.equal(run.result.code, 0, run.output);
    assertCalculator(run);
});

test("Native interactive Agent tool handles partial native prompts", windowsOnly, async () => {
    const tool = createProcessTool("pwsh");
    const script = `${native} -e ${quote(partialNativeCalculator)}; Write-Output 'AFTER-INTERACTION'`;

    const run = await interaction(script, tool.run, tool.stop, answers, {
        nativeInteraction: true
    });

    assert.deepEqual(run.result, success(undefined, 0));
    assertCalculator(run);
});

test("Native interactive execution supports EOF-dependent native programs", windowsOnly, async () => {
    const source = [
        'let received = "";',
        'process.stdin.on("data", chunk => received += chunk);',
        'process.stdin.on("end", () => console.log("RECEIVED="+received.trim()));',
        'process.stdout.write("EOF> ");'
    ].join(" ");

    const script = `${native} -e ${quote(source)}; Write-Output 'AFTER-INTERACTION'`;

    const run = await interaction(script, runShell, shell.stop, [
        { prompt: "EOF>", value: "Grüße\r\n", end: true }
    ], { nativeInteraction: true });

    assert.equal(run.result.code, 0, run.output);
    assert.deepEqual(run.results, [{ ok: true }, { ok: true }]);
    assert.match(run.output, /RECEIVED=Grüße/);
    assert.match(run.output, /AFTER-INTERACTION/);
});

test("Native interactive execution keeps native stderr warnings nonfatal", windowsOnly, async () => {
    const script = `${native} -e 'console.error("NATIVE-WARNING");console.log("NATIVE-SUCCESS")'`;

    const run = await interaction(script, runShell, shell.stop, [], {
        nativeInteraction: true
    });

    assert.equal(run.result.code, 0, run.output);
    assert.match(run.output, /NATIVE-WARNING/);
    assert.match(run.output, /NATIVE-SUCCESS/);
});

test("Native interactive execution preserves native nonzero exit codes", windowsOnly, async () => {
    const run = await interaction(`${native} -e 'process.exit(7)'`, runShell, shell.stop, [], {
        nativeInteraction: true
    });

    assert.equal(run.result.code, 7, run.output);
});

test("Native interactive execution preserves explicit script exit codes", windowsOnly, async () => {
    const run = await interaction('Write-Output "BEFORE-EXIT"; exit 9', runShell, shell.stop, [], {
        nativeInteraction: true
    });

    assert.equal(run.result.code, 9, run.output);
    assert.match(run.output, /BEFORE-EXIT/);
});

test("Native interactive execution stops on unhandled PowerShell errors by default", windowsOnly, async () => {
    const run = await interaction(
        'Write-Error "STRICT-ERROR"; Write-Output "MUST-NOT-CONTINUE"',
        runShell, shell.stop, [], { nativeInteraction: true }
    );

    assert.equal(run.result.code, 1, run.output);
    assert.match(run.output, /STRICT-ERROR/);
    assert.doesNotMatch(run.output, /MUST-NOT-CONTINUE/);
});

test("Native interactive execution preserves handled exceptions", windowsOnly, async () => {
    const run = await interaction(
        'try { Write-Error "HANDLED" } catch { Write-Output "RECOVERED" }',
        runShell, shell.stop, [], { nativeInteraction: true }
    );

    assert.equal(run.result.code, 0, run.output);
    assert.match(run.output, /RECOVERED/);
});

test("Native interactive execution respects explicit error suppression", windowsOnly, async () => {
    const run = await interaction(
        'Write-Error "SUPPRESSED" -ErrorAction SilentlyContinue; Write-Output "CONTINUED"',
        runShell, shell.stop, [], { nativeInteraction: true }
    );

    assert.equal(run.result.code, 0, run.output);
    assert.match(run.output, /CONTINUED/);
    assert.doesNotMatch(run.output, /SUPPRESSED/);
});

test("Native interactive Shell requires an input handler", windowsOnly, () => {
    const result = shell.run({
        input: 'Write-Output "MUST-NOT-START"',
        cwd: os.tmpdir(),
        nativeInteraction: true,
        onOutput() {},
        onExit() { assert.fail("Invalid execution must not start"); }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /input handler/);
});

test("Shell receives two partial stderr prompts before sending input", windowsOnly, async () => {
    const script = calculator.replaceAll("[Console]::Write(", "[Console]::Error.Write(");

    const run = await interaction(script, runShell, shell.stop, answers);

    assert.equal(run.result.code, 0, run.output);
    assertCalculator(run);
    assert.equal((await run.input.send("late")).ok, false);
});

test("Agent process tools receive two partial stderr prompts", windowsOnly, async () => {
    const tool = createProcessTool("pwsh");
    const script = calculator.replaceAll("[Console]::Write(", "[Console]::Error.Write(");

    const run = await interaction(script, tool.run, tool.stop, answers);

    assert.deepEqual(run.result, success(undefined, 0));
    assertCalculator(run);
    assert.equal((await run.input.send("late")).ok, false);
});

test("Structured errors remain detectable after partial stderr interaction", windowsOnly, async () => {
    const script = [
        '[Console]::Error.Write("FIRST> ")',
        '$answer = [Console]::ReadLine()',
        '[Console]::Error.WriteLine("")',
        'Write-Error "ERROR-AFTER-INPUT"',
        'Write-Output "RECEIVED=$answer"'
    ].join("\n");

    const run = await interaction(script, runShell, shell.stop, [
        { prompt: "FIRST>", value: "19\r\n" }
    ]);

    assert.equal(run.actionsExecuted, 1);
    assert.deepEqual(run.results, [{ ok: true }]);
    assert.equal(run.result.code, 1, run.output);
    assert.ok(run.output.includes("ERROR-AFTER-INPUT"), run.output);
    assert.ok(run.output.includes("RECEIVED=19"), run.output);
});