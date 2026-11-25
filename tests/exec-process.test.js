const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const exec = require("../agent/tools/exec");
const pwsh = require("../agent/tools/pwsh");

const windowsOnly = { skip: process.platform !== "win32", timeout: 30000 };

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-exec-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function capture(cwd, signal) {
    const frames = [];

    return {
        frames,
        context: {
            cwd, signal,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            }
        },
        content() {
            return frames.filter(frame => frame.kind !== "structural" && frame.stream !== "diagnostic")
                .map(frame => frame.text).join("");
        },
        structural() {
            return frames.filter(frame => frame.kind === "structural")
                .map(frame => frame.text).join("");
        }
    };
}

async function runAgent(lines, cwd) {
    const source = ["@agent-start", ...lines, "@agent-end"].join("\n");
    const events = [];
    const output = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: source, cwd,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else if (metadata?.stream !== "diagnostic") output.push(text);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    return { exit, events, output: output.join("") };
}

test("Exec and pwsh produce equivalent PowerShell output in the selected root", windowsOnly, async t => {
    const cwd = fixture(t);

    const command = '$value = "a=b"; 1..3 | ForEach-Object { "$value-$_" }; (Get-Location).Path; Write-Warning "expected warning"';
    const inline = capture(cwd);
    const fenced = capture(cwd);

    const inlineResult = await exec.run(command, inline.context);
    const fencedResult = await pwsh.run({ script: command }, fenced.context);

    assert.deepEqual(inlineResult, { ok: true, exitCode: 0 });
    assert.deepEqual(fencedResult, inlineResult);

    assert.equal(inline.content(), fenced.content());

    for (const value of ["a=b-1", "a=b-2", "a=b-3", cwd, "expected warning"]) {
        assert.ok(inline.content().includes(value), `Missing output: ${value}`);
    }

    assert.match(inline.structural(), /~~:exec/);
    assert.match(inline.structural(), /\[exec exit 0\]/);

    assert.match(fenced.structural(), /~~:pwsh/);
    assert.match(fenced.structural(), /\[pwsh exit 0\]/);
});

test("Exec propagates nonzero exit codes and PowerShell diagnostics", windowsOnly, async t => {
    const cwd = fixture(t);
    const failed = capture(cwd);

    const result = await exec.run("exit 7", failed.context);

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 7);
    assert.match(result.error, /exec exit 7/);
    assert.match(failed.structural(), /\[exec exit 7\]/);

    const diagnostic = capture(cwd);

    const error = await exec.run(
        "Write-Error 'expected exec error' -ErrorAction Continue; Write-Output 'continued'",
        diagnostic.context
    );

    assert.equal(error.ok, false);
    assert.match(error.error, /expected exec error/);
    assert.match(diagnostic.content(), /continued/);
    assert.ok(diagnostic.frames.some(frame => frame.stream === "diagnostic"));
});

test("Exec cancellation prevents later side effects and releases the process lock", windowsOnly, async t => {
    const cwd = fixture(t);
    const controller = new AbortController();
    const interrupted = capture(cwd, controller.signal);

    const pending = exec.run(
        "Start-Sleep -Seconds 15; Set-Content -LiteralPath 'unexpected.txt' -Value 'unexpected'",
        interrupted.context
    );

    assert.ok(pending instanceof Promise);

    controller.abort();

    const result = await pending;

    assert.equal(result.ok, false);
    assert.match(result.error, /cancelled/i);
    assert.match(interrupted.structural(), /\[exec exit /);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

    const next = capture(cwd);
    const nextResult = await exec.run("Write-Output 'AFTER-CANCELLATION'", next.context);

    assert.equal(nextResult.ok, true);
    assert.equal(nextResult.exitCode, 0);
    assert.match(next.content(), /AFTER-CANCELLATION/);
});

test("Exec failures follow section policies and use shared output processing", windowsOnly, async t => {
    const cwd = fixture(t);

    const result = await runAgent([
        "~~:section error=continue-next-tool",
        "~~:exec exit 7",
        "~~:exec Write-Output 'RECOVERED'",
        "~~:section error=stop",
        "~~:exec exit 9",
        "~~:exec Set-Content -LiteralPath 'unexpected.txt' -Value 'unexpected'"
    ], cwd);

    assert.equal(result.exit.code, 1);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "done", "failed", "skipped"]
    );

    assert.match(result.output, /\[exec exit 7\]/);
    assert.match(result.output, /(?:^|\r?\n)RECOVERED\r?\n/);
    assert.match(result.output, /\[exec exit 9\]/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 2/);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);
});

test("Exec obeys section timeouts and subsequent sections resume normally", windowsOnly, async t => {
    const cwd = fixture(t);

    const result = await runAgent([
        "~~:section timeout=1200 error=skip-section",
        "~~:exec Start-Sleep -Seconds 15; Set-Content -LiteralPath 'unexpected.txt' -Value 'unexpected'",
        "~~:exec Set-Content -LiteralPath 'skipped.txt' -Value 'unexpected'",
        "~~:section title=Recovery",
        "~~:exec Write-Output 'AFTER-TIMEOUT'"
    ], cwd);

    assert.equal(result.exit.code, 1);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["interrupted", "skipped", "done"]
    );

    assert.match(result.output, /Sections timed out: 1/);
    assert.match(result.output, /(?:^|\r?\n)AFTER-TIMEOUT\r?\n/);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);
    assert.equal(fs.existsSync(path.join(cwd, "skipped.txt")), false);
});