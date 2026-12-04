const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const shell = require("../shell");
const agent = require("../agent");
const { START_MARKER, END_MARKER } = require("../agent/protocol");
const { getPowerShellRuntime } = require("../shell/runtime");
const { createShellDiagnosticService } = require("../shell/diagnostics");

const windowsOnly = {
    skip: process.platform !== "win32",
    timeout: 30000
};

function quote(value) {
    return "'" + value.replace(/'/g, "''") + "'";
}

const nodeCommand = "& " + quote(process.execPath);

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-modern-pwsh-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const cwd = path.join(directory, "Ordner mit Leerzeichen Österreich");

    fs.mkdirSync(cwd);

    return fs.realpathSync.native(cwd);
}

function execute(module, input, cwd, runtimeVersion) {
    return new Promise((resolve, reject) => {
        const output = [];
        const diagnostics = [];

        let started;

        try {
            started = module.run({
                input, cwd,
                runtimeInfo: runtimeVersion ? { ...require("../shell/runtime-metadata").describePlatform("win32"), ok: true, version: runtimeVersion } : undefined,
                onOutput(text, metadata = {}) {
                    if (metadata.event) return;

                    if (metadata.stream === "diagnostic") {
                        diagnostics.push(String(text));
                    } else {
                        output.push(String(text));
                    }
                },
                onExit(result) {
                    resolve({
                        ...result,
                        output: output.join(""),
                        diagnostics: diagnostics.join("")
                    });
                }
            });
        } catch (error) {
            reject(error);
            return;
        }

        if (!started.ok) {
            reject(new Error(started.error ?? "Execution could not start."));
        }
    });
}

function executeShell(input, cwd) {
    return execute(shell, input, cwd);
}

function executeAgent(lines, cwd) {
    return execute(agent, [START_MARKER, ...lines, END_MARKER].join("\n"), cwd, getPowerShellRuntime().version);
}

function pwsh(script) {
    return ["~~:pwsh", "```powershell", script, "```"];
}

test("Shell uses the validated modern PowerShell runtime", windowsOnly, async t => {
    const cwd = fixture(t);
    const runtime = getPowerShellRuntime();

    const result = await executeShell([
        "$PSVersionTable.PSVersion.ToString()",
        "$PSVersionTable.PSEdition",
        "(Get-Process -Id $PID).Path"
    ].join("\n"), cwd);

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes(runtime.version), result.output);
    assert.ok(result.output.includes("Core"), result.output);
    assert.ok(result.output.toLowerCase().includes(runtime.executable.toLowerCase()),
        result.output);
});

test("Agent pwsh and exec use the same validated interpreter", windowsOnly, async t => {
    const cwd = fixture(t);
    const runtime = getPowerShellRuntime();

    const result = await executeAgent([
        ...pwsh('Write-Output "PWSH_ENGINE=$($PSVersionTable.PSVersion)"'),
        '~~:exec Write-Output "EXEC_ENGINE=$($PSVersionTable.PSVersion)"'
    ], cwd);

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("platform: win32\r\n"), result.output);
    assert.ok(result.output.includes("runtime: powershell\r\n"), result.output);
    assert.ok(result.output.includes(`runtime-version: ${runtime.version}\r\n`), result.output);
    assert.ok(result.output.includes("Platform-unavailable tools: bash\r\n"), result.output);
    assert.ok(result.output.includes(`PWSH_ENGINE=${runtime.version}`), result.output);
    assert.ok(result.output.includes(`EXEC_ENGINE=${runtime.version}`), result.output);
});

test("Shell supports modern null coalescing and ternary expressions", windowsOnly, async t => {
    const result = await executeShell([
        '$value = $null ?? "FALLBACK"',
        '$true ? $value : "OTHER"'
    ].join("\n"), fixture(t));

    assert.equal(result.code, 0, result.output);
    assert.equal(result.output.trim(), "FALLBACK");
});

test("Agent process tools accept modern PowerShell syntax", windowsOnly, async t => {
    const result = await executeAgent([
        ...pwsh('$value = $null ?? "MODERN-PWSH"; $true ? $value : "OTHER"'),
        '~~:exec $null ?? "MODERN-EXEC"'
    ], fixture(t));

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("MODERN-PWSH\r\n"), result.output);
    assert.ok(result.output.includes("MODERN-EXEC\r\n"), result.output);
});

test("Modern runtime preserves native quotes, empty arguments and Unicode", windowsOnly, async t => {
    const result = await executeShell(
        `${nodeCommand} -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- ` +
        `'two words' 'say "hello"' '' 'Grüße' 'C:\\directory\\'`,
        fixture(t)
    );

    assert.equal(result.code, 0, result.output);

    assert.deepEqual(JSON.parse(result.output.trim()), [
        "two words", 'say "hello"', "", "Grüße", "C:\\directory\\"
    ]);
});

test("Modern runtime preserves embedded JavaScript quotes in Agent exec", windowsOnly, async t => {
    const result = await executeAgent([
        `~~:exec ${nodeCommand} -e 'console.log("NATIVE-EXEC-OK")'`
    ], fixture(t));

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("NATIVE-EXEC-OK\r\n"), result.output);
});

test("Shell retains Unicode output and working directories", windowsOnly, async t => {
    const cwd = fixture(t);

    const result = await executeShell([
        'Write-Output "Grüße aus Österreich — 日本語"',
        '[Environment]::CurrentDirectory',
        '(Get-Location).Path'
    ].join("\n"), cwd);

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("Grüße aus Österreich — 日本語"), result.output);
    assert.ok(result.output.includes(cwd), result.output);
});

test("Native stderr warnings do not turn successful Shell executions into failures", windowsOnly, async t => {
    const result = await executeShell(
        `${nodeCommand} -e 'console.error("NATIVE-WARNING"); console.log("NATIVE-SUCCESS")'`,
        fixture(t)
    );

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("NATIVE-WARNING"), result.output);
    assert.ok(result.output.includes("NATIVE-SUCCESS"), result.output);
});

test("Native stderr warnings do not stop subsequent Agent tools", windowsOnly, async t => {
    const result = await executeAgent([
        `~~:exec ${nodeCommand} -e 'console.error("NATIVE-WARNING")'`,
        "~~:echo CONTINUED-AFTER-WARNING"
    ], fixture(t));

    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes("NATIVE-WARNING"), result.output);
    assert.ok(result.output.includes("CONTINUED-AFTER-WARNING"), result.output);
});

test("Shell preserves native and explicit script exit codes", windowsOnly, async t => {
    const cwd = fixture(t);

    const native = await executeShell(`${nodeCommand} -e 'process.exit(7)'`, cwd);
    const explicit = await executeShell('Write-Output "BEFORE-EXIT"; exit 9', cwd);

    assert.equal(native.code, 7, native.output);
    assert.equal(explicit.code, 9, explicit.output);
    assert.ok(explicit.output.includes("BEFORE-EXIT"));
});

test("Modern nonterminating PowerShell errors remain execution failures", windowsOnly, async t => {
    const cwd = fixture(t);
    const script = 'Write-Error "MODERN-ERROR"; Write-Output "AFTER-ERROR"';

    const shellResult = await executeShell(script, cwd);

    assert.equal(shellResult.code, 1, shellResult.output);
    assert.ok(shellResult.output.includes("MODERN-ERROR"), shellResult.output);
    assert.ok(shellResult.output.includes("AFTER-ERROR"), shellResult.output);
    assert.ok(shellResult.diagnostics.includes("MODERN-ERROR"), shellResult.diagnostics);

    const agentResult = await executeAgent([
        ...pwsh(script),
        "~~:echo SHOULD-NOT-EXECUTE"
    ], cwd);

    assert.equal(agentResult.code, 1, agentResult.output);
    assert.ok(agentResult.output.includes("MODERN-ERROR"), agentResult.output);
});

test("Terminating PowerShell errors still fail execution", windowsOnly, async t => {
    const result = await executeShell('throw "MODERN-TERMINATING"', fixture(t));

    assert.equal(result.code, 1, result.output);
    assert.ok(result.output.includes("MODERN-TERMINATING"), result.output);
    assert.ok(result.diagnostics.includes("MODERN-TERMINATING"), result.diagnostics);
});

test("Agent Git execution remains functional under the modern runtime", windowsOnly, async t => {
    const result = await executeAgent(["~~:git --version"], fixture(t));

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /git version \d+\.\d+/i);
});

test("Live diagnostics recognize valid modern PowerShell syntax", windowsOnly, async t => {
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const result = await service.diagnose(
        '$value = $null ?? "FALLBACK"; $true ? $value : "OTHER"'
    );

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.diagnostics, []);
});

test("Modern syntax diagnostics retain UTF-16 ranges for invalid source", windowsOnly, async t => {
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const source = '$value = "Österreich 🙂"; $null ?? )';
    const result = await service.diagnose(source);

    assert.equal(result.ok, true, result.error);
    assert.ok(result.diagnostics.length > 0);

    const unexpectedOffset = source.lastIndexOf(")");

    assert.ok(result.diagnostics.some(diagnostic =>
        diagnostic.start === unexpectedOffset &&
        diagnostic.end === unexpectedOffset + 1
    ), JSON.stringify(result.diagnostics));
});

test("Modern live diagnostics parse source without executing it", windowsOnly, async t => {
    const cwd = fixture(t);
    const target = path.join(cwd, "must-not-exist.txt");
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const result = await service.diagnose(
        `Set-Content -LiteralPath ${quote(target)} -Value ($null ?? "EXECUTED")`
    );

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(fs.existsSync(target), false);
});