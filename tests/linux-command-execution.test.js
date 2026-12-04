const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const exec = require("../agent/tools/exec");
const git = require("../agent/tools/git");
const pwsh = require("../agent/tools/pwsh");
const shell = require("../shell");

const linuxOnly = { skip: process.platform !== "linux", timeout: 15000 };

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-linux-execution-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function capture(cwd) {
    const frames = [];

    return {
        context: {
            cwd,
            signal: AbortSignal.timeout(10000),
            nativeInteraction: false,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            }
        },
        content() {
            return frames.filter(frame => frame.kind !== "structural").map(frame => frame.text).join("");
        },
        output() {
            return frames.map(frame => frame.text).join("");
        }
    };
}

test("Linux exec uses Bash and preserves ordinary stderr and exit semantics", linuxOnly, async t => {
    const cwd = fixture(t);
    const output = capture(cwd);

    const result = await exec.run(
        "false; printf 'BASH_RECOVERED\\n'; printf 'ORDINARY_STDERR\\n' >&2",
        output.context
    );

    assert.equal(result.ok, true, output.output());
    assert.equal(result.exitCode, 0);
    assert.match(output.content(), /BASH_RECOVERED/);
    assert.match(output.content(), /ORDINARY_STDERR/);
    assert.match(output.output(), /\[exec exit 0\]/);
});

test("Linux exec propagates nonzero exit codes and allows subsequent execution", linuxOnly, async t => {
    const cwd = fixture(t);
    const output = capture(cwd);

    const result = await exec.run("exit 7", output.context);

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 7);
    assert.match(output.output(), /\[exec exit 7\]/);

    const recovery = capture(cwd);

    const next = await exec.run("printf 'RECOVERED\\n'", recovery.context);

    assert.equal(next.ok, true, recovery.output());
    assert.equal(recovery.content(), "RECOVERED\n");
});

test("Linux noninteractive exec receives immediate stdin EOF", linuxOnly, async t => {
    const cwd = fixture(t);
    const output = capture(cwd);

    const result = await exec.run(
        "if IFS= read -r value; then exit 8; else printf 'EOF\\n'; fi",
        output.context
    );

    assert.equal(result.ok, true, output.output());
    assert.equal(output.content(), "EOF\n");
});

test("Linux Git tool initializes and queries a real repository", linuxOnly, async t => {
    const cwd = fixture(t);
    const init = capture(cwd);

    const created = await git.run("init -q", init.context);

    assert.equal(created.ok, true, init.output());
    assert.equal(fs.statSync(path.join(cwd, ".git")).isDirectory(), true);

    const query = capture(cwd);
    const result = await git.run("rev-parse --is-inside-work-tree", query.context);

    assert.equal(result.ok, true, query.output());
    assert.equal(query.content().trim(), "true");
});

test("Linux pwsh returns a structured unavailable-tool failure", linuxOnly, async t => {
    const cwd = fixture(t);
    const output = capture(cwd);

    const result = await pwsh.run({ script: "Write-Output 'unexpected'" }, output.context);

    assert.equal(result.ok, false);
    assert.match(result.error, /pwsh tool is unavailable on Linux/);
    assert.equal(output.content(), "");
});

function runShell(cwd, input) {
    const frames = [];

    return new Promise((resolve, reject) => {
        const started = shell.run({
            cwd, input, nativeInteraction: false,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            },
            onExit(result) {
                resolve({
                    ...result,
                    output: frames.map(frame => frame.text).join("")
                });
            }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

test("Linux Shell workspace executes multiline Bash in the selected root", linuxOnly, async t => {
    const cwd = fixture(t);

    const result = await runShell(cwd, [
        "value='Grüße'",
        'printf "%s\\n" "$value"',
        "printf '%s\\n' \"$PWD\"",
        "printf 'marker\\n' > shell-marker.txt"
    ].join("\r\n"));

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Grüße/);
    assert.ok(result.output.includes(cwd));
    assert.equal(fs.readFileSync(path.join(cwd, "shell-marker.txt"), "utf8"), "marker\n");
    assert.equal(shell.getExecutionSnapshot(), null);
});

test("Linux Shell workspace preserves nonzero status and ordinary stderr", linuxOnly, async t => {
    const cwd = fixture(t);

    const result = await runShell(cwd, "printf 'ordinary warning\\n' >&2; exit 9");

    assert.equal(result.code, 9);
    assert.match(result.output, /ordinary warning/);

    const recovered = await runShell(cwd, "printf 'SHELL_RECOVERED\\n'");

    assert.equal(recovered.code, 0, recovered.output);
    assert.match(recovered.output, /SHELL_RECOVERED/);
});