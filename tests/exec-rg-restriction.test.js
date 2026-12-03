const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const exec = require("../agent/tools/exec");
const pwsh = require("../agent/tools/pwsh");
const { resolveRgExecutable } = require("../agent/tools/rg");

const restriction = /Direct ripgrep invocations are not allowed in exec/i;
const windowsOnly = { skip: process.platform !== "win32", timeout: 60000 };

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-exec-rg-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function capture(cwd, nativeInteraction) {
    const frames = [];

    return {
        context: {
            cwd, nativeInteraction,
            signal: AbortSignal.timeout(10000),
            onInputReady() { return {}; },
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            }
        },
        content() {
            return frames.filter(frame => frame.kind !== "structural" &&
                frame.stream !== "diagnostic").map(frame => frame.text).join("");
        },
        text() {
            return frames.map(frame => frame.text).join("");
        }
    };
}

test("Exec rejects statically identified ripgrep invocations under both input policies", windowsOnly, async t => {
    const cwd = fixture(t);

    const commands = [
        "rg hello",
        "rg hello .",
        "rg.exe hello .",
        "RG.EXE --version",
        "& 'rg' hello .",
        '& "rg.exe" hello .',
        "& 'C:/nonexistent/path/rg.exe' hello .",
        String.raw`& 'C:\nonexistent path\rg.exe' hello .`,
        "'hello' | rg hello -",
        "& { rg hello . }",
        "$(rg hello .)"
    ];

    for (const nativeInteraction of [true, false]) {
        for (const command of commands) {
            const output = capture(cwd, nativeInteraction);
            const result = await exec.run(command, output.context);

            assert.equal(result.ok, false, command);
            assert.match(result.error, restriction, output.text());
            assert.equal(result.exitCode, 1, command);
        }
    }
});

test("Exec rejects a prohibited command before executing earlier statements", windowsOnly, async t => {
    const cwd = fixture(t);
    const marker = path.join(cwd, "unexpected.txt");

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);

        const result = await exec.run(
            "Set-Content -LiteralPath 'unexpected.txt' -Value 'unexpected'; rg hello .",
            output.context
        );

        assert.equal(result.ok, false);
        assert.match(result.error, restriction, output.text());
        assert.equal(fs.existsSync(marker), false);
    }
});

test("Exec does not confuse ripgrep strings and comments with invocations", windowsOnly, async t => {
    const cwd = fixture(t);

    const commands = [
        "Write-Output 'rg hello .'",
        'Write-Output "rg.exe hello ."',
        "Write-Output 'ordinary output'; # rg hello .",
        "Write-Output rg",
        "'rg.exe'",
        "Write-Output 'C:/some/path/rg.exe'"
    ];

    for (const nativeInteraction of [true, false]) {
        for (const command of commands) {
            const output = capture(cwd, nativeInteraction);
            const result = await exec.run(command, output.context);

            assert.equal(result.ok, true, output.text());
            assert.doesNotMatch(output.content(), restriction);
        }
    }
});

test("Exec preserves ordinary PowerShell syntax-error handling", windowsOnly, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);
        const result = await exec.run("Write-Output (", output.context);

        assert.equal(result.ok, false);
        assert.doesNotMatch(result.error, restriction);
    }
});

test("Rejected exec invocations release the process lock", windowsOnly, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const rejected = capture(cwd, nativeInteraction);
        const result = await exec.run("rg hello", rejected.context);

        assert.equal(result.ok, false);
        assert.match(result.error, restriction);

        const recovered = capture(cwd, nativeInteraction);
        const next = await exec.run("Write-Output 'AFTER-REJECTION'", recovered.context);

        assert.equal(next.ok, true, recovered.text());
        assert.match(recovered.content(), /AFTER-REJECTION/);
    }
});

test("Rejected ripgrep commands follow the Agent section error policy", windowsOnly, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = [];
        const events = [];

        const source = [
            "@agent-start",
            "~~:section timeout=15000 error=continue-next-tool",
            "~~:exec rg hello .",
            "~~:echo RECOVERED-AFTER-RG-REJECTION",
            "~~:section timeout=15000 error=stop",
            "~~:exec rg hello",
            "~~:exec Set-Content -LiteralPath 'unexpected.txt' -Value 'unexpected'",
            "@agent-end"
        ].join("\n");

        const exit = await new Promise((resolve, reject) => {
            const started = agent.run({
                input: source, cwd, nativeInteraction,
                onInputReady() { return {}; },
                onOutput(text, metadata) {
                    if (metadata?.event) events.push(metadata);
                    else output.push(text);
                },
                onExit: resolve
            });

            if (!started.ok) reject(new Error(started.error));
        });

        const text = output.join("");

        assert.equal(exit.code, 1, text);
        assert.match(text, restriction);
        assert.match(text, /RECOVERED-AFTER-RG-REJECTION/);
        assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

        assert.deepEqual(
            events.filter(event => event.event === "tool-end").map(event => event.status),
            ["failed", "done", "failed", "skipped"]
        );
    }
});

let installedRg = null;

try {
    installedRg = resolveRgExecutable();
} catch {
    // The rejection tests do not require ripgrep to be installed.
}

const realRgOptions = {
    ...windowsOnly, skip: windowsOnly.skip || !installedRg
};

test("Exec permits inspecting ripgrep with Get-Command", realRgOptions, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);
        const result = await exec.run("Get-Command rg", output.context);

        assert.equal(result.ok, true, output.text());
        assert.doesNotMatch(output.content(), restriction);
    }
});

test("Pwsh continues to permit intentional ripgrep stdin searches", realRgOptions, async t => {
    const cwd = fixture(t);

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);

        const result = await pwsh.run({
            script: "'RG_EXPLICIT_STDIN_PROBE' | rg --no-config -n 'RG_EXPLICIT_STDIN_PROBE' -; exit $LASTEXITCODE"
        }, output.context);

        assert.equal(result.ok, true, output.text());
        assert.match(output.content(), /1:RG_EXPLICIT_STDIN_PROBE/);
        assert.doesNotMatch(output.content(), restriction);
    }
});

test("Pwsh continues to permit explicit native ripgrep filesystem searches", realRgOptions, async t => {
    const cwd = fixture(t);

    fs.writeFileSync(path.join(cwd, "example.txt"), "RG_FILESYSTEM_PROBE\n");

    for (const nativeInteraction of [true, false]) {
        const output = capture(cwd, nativeInteraction);

        const result = await pwsh.run({
            script: "rg --no-config -n 'RG_FILESYSTEM_PROBE' -g 'example.txt' .; exit $LASTEXITCODE"
        }, output.context);

        assert.equal(result.ok, true, output.text());
        assert.match(output.content(), /example\.txt:1:RG_FILESYSTEM_PROBE/);
        assert.doesNotMatch(output.content(), restriction);
    }
});