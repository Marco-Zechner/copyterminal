const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { inspectBashExec } = require("../shell/bash-exec-inspection");
const { validateBashExec, MAX_SOURCE_BYTES } = require("../shell/bash-exec-preflight");

const agent = require("../agent");
const exec = require("../agent/tools/exec");
const bash = require("../agent/tools/bash");

const restriction = /Direct ripgrep invocations are not allowed in exec/i;
const linuxOnly = { skip: process.platform !== "linux", timeout: 60000 };

const prohibited = [
    "rg hello .",
    "'rg' hello .",
    '"rg" hello .',
    "/usr/bin/rg hello .",
    "'/some directory/rg' hello .",
    "./rg hello .",
    String.raw`r\g hello .`,
    "r'g' hello .",
    'r"g" hello .',
    "$'rg' hello .",
    String.raw`$'\x72\x67' hello .`,
    String.raw`$'\162\147' hello .`,
    String.raw`$'\u0072\u0067' hello .`,
    "VAR=value rg hello .",
    "printf hello | rg hello -",
    "echo before; rg hello .",
    "true && rg hello .",
    "false || rg hello .",
    "(rg hello .)",
    "{ rg hello .; }",
    "$(rg hello .)",
    'echo "$(rg hello .)"',
    'echo <(rg hello .)',
    'echo `rg hello .`',
    "if true; then rg hello .; fi",
    "f() { rg hello .; }; f",
    "command rg hello .",
    "command -p -- rg hello .",
    "exec rg hello .",
    "exec -a alternate rg hello .",
    "env VAR=value rg hello .",
    "env -i /usr/bin/rg hello .",
    "env -u VARIABLE rg hello .",
    "command env VAR=value rg hello .",
    "printf '%s\\n' Grüße; rg hello ."
];

const allowed = [
    "echo 'rg hello .'",
    'echo "rg hello ."',
    "echo rg",
    "echo hello # rg hello .",
    "echo '$(rg hello .)'",
    "echo '/usr/bin/rg'",
    "command -v rg",
    "command -V rg",
    "command -pv rg",
    "type rg",
    "env -u rg echo hello",
    "exec -a rg echo hello",
    "name=rg",
    "rg() { echo hello; }",
    "RG hello .",
    String.raw`"r\g" hello .`,
    String.raw`'r\g' hello .`,
    String.raw`r\\g hello .`,
    'name=rg; "$name" hello .'
];

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-exec-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function capture(cwd, nativeInteraction = false) {
    const frames = [];
    let inputAttachments = 0;

    return {
        context: {
            cwd, nativeInteraction,
            signal: AbortSignal.timeout(20000),
            onInputReady: nativeInteraction ? () => {
                inputAttachments++;
                return {};
            } : undefined,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            }
        },
        inputAttachments: () => inputAttachments,
        content: () => frames.filter(frame => frame.kind !== "structural").map(frame => frame.text).join(""),
        output: () => frames.map(frame => frame.text).join("")
    };
}

test("Bash AST rejects direct static ripgrep calls and common command wrappers", async () => {
    for (const source of prohibited) {
        await assert.rejects(inspectBashExec(source), restriction, source);
    }
});

test("Bash AST distinguishes ordinary arguments, comments and dynamic names", async () => {
    for (const source of allowed) {
        await assert.doesNotReject(inspectBashExec(source), source);
    }
});

test("Bash AST reports malformed syntax without classifying it as ripgrep", async () => {
    await assert.rejects(inspectBashExec("echo ("), error => {
        assert.match(error.message, /Bash exec syntax validation failed/);
        assert.doesNotMatch(error.message, restriction);
        return true;
    });
});

test("Bash preflight worker returns success and structured validation errors", async () => {
    await validateBashExec("echo hello");
    await assert.rejects(validateBashExec("rg hello ."), restriction);
    await assert.rejects(validateBashExec("echo ("), /syntax validation failed/);
});

test("Bash preflight enforces its source-size and NUL limits", async () => {
    await assert.rejects(
        validateBashExec("echo " + "x".repeat(MAX_SOURCE_BYTES)),
        /64 KiB/
    );

    await assert.rejects(validateBashExec("echo a\0b"), /NUL/);
});

test("Bash preflight respects cancellation before and during initialization", async () => {
    const before = new AbortController();
    before.abort();

    await assert.rejects(validateBashExec("echo hello", {
        signal: before.signal
    }), /cancelled/);

    const during = new AbortController();

    const pending = validateBashExec("echo hello", {
        signal: during.signal
    });

    during.abort();

    await assert.rejects(pending, /cancelled/);

    await validateBashExec("echo recovered");
});

test("Bash preflight timeout settles its worker and allows another validation", async () => {
    await assert.rejects(
        validateBashExec("echo hello", { timeoutMs: 1 }),
        /validation timed out/
    );

    await validateBashExec("echo recovered");
});

test("Linux exec rejects ripgrep before any user command or input session starts", linuxOnly, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);

        const result = await exec.run(
            "printf unexpected > unexpected.txt; rg hello .",
            output.context
        );

        assert.equal(result.ok, false, output.output());
        assert.match(result.error, restriction);
        assert.equal(result.exitCode, 1);
        assert.equal(output.inputAttachments(), 0);
        assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);
        assert.match(output.output(), /\[exec exit 1\]/);
    }
});

test("Linux exec permits ordinary ripgrep references under both input policies", linuxOnly, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);

        const result = await exec.run(
            "printf '%s\\n' 'rg hello .'; # rg hello .",
            output.context
        );

        assert.equal(result.ok, true, output.output());
        assert.equal(output.content(), "rg hello .\n");
    }
});

test("Linux exec releases its preflight lock after cancellation", linuxOnly, async t => {
    const cwd = fixture(t);
    const first = capture(cwd);

    const pending = exec.run(
        "printf unexpected > unexpected.txt",
        first.context
    );

    const concurrent = await exec.run("echo second", capture(cwd).context);

    assert.equal(concurrent.ok, false);
    assert.match(concurrent.error, /already running/);

    assert.equal(exec.stop().ok, true);

    const cancelled = await pending;

    assert.equal(cancelled.ok, false);
    assert.match(cancelled.error, /cancelled/);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

    const output = capture(cwd);

    const recovered = await exec.run("echo recovered", output.context);

    assert.equal(recovered.ok, true, output.output());
    assert.match(output.content(), /recovered/);
});

test("Linux exec rejection follows Agent section error policies", linuxOnly, async t => {
    const cwd = fixture(t);
    const frames = [];
    const events = [];

    const source = [
        "@agent-start",
        "~~:section error=continue-next-tool timeout=15000",
        "~~:exec rg hello .",
        "~~:echo RECOVERED",
        "~~:section error=stop timeout=15000",
        "~~:exec rg hello .",
        "~~:exec printf unexpected > unexpected.txt",
        "@agent-end"
    ].join("\n");

    const result = await new Promise((resolve, reject) => {
        const started = agent.run({
            cwd, input: source,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else frames.push(text);
            },
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    assert.equal(result.code, 1, frames.join(""));
    assert.match(frames.join(""), restriction);
    assert.match(frames.join(""), /RECOVERED/);

    assert.deepEqual(
        events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "done", "failed", "skipped"]
    );

    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);
});

test("Linux bash permits intentional native ripgrep stdin searches", linuxOnly, async t => {
    const cwd = fixture(t);
    const output = capture(cwd);

    const result = await bash.run({
        script: "printf 'EXPLICIT_RG_PROBE\\n' | rg --no-config -n EXPLICIT_RG_PROBE -"
    }, output.context);

    assert.equal(result.ok, true, output.output());
    assert.match(output.content(), /1:EXPLICIT_RG_PROBE/);
});