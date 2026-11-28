const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { trackChildProcess } = require("../shell/process-lifecycle");
const shell = require("../shell");

test("Normal process completion preserves output without drain warnings", { timeout: 10000 }, async () => {
    const child = spawn(process.execPath, ["-e", "console.log('NORMAL_OUTPUT')"], {
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });

    const warnings = [];
    let output = "";

    trackChildProcess(child, message => warnings.push(message));
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.resume();

    const [code] = await once(child, "close");

    assert.equal(code, 0);
    assert.match(output, /NORMAL_OUTPUT/);
    assert.deepEqual(warnings, []);
});

test("An exited process cannot remain locked by inherited descendant pipes", { timeout: 10000 }, async () => {
    const source = [
        "const { spawn } = require('node:child_process');",
        "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], {",
        "    detached: true, stdio: ['ignore', 1, 2], windowsHide: true",
        "});",
        "child.unref();",
        "console.log('PARENT_EXITING');"
    ].join("\n");

    const child = spawn(process.execPath, ["-e", source], {
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });

    const warnings = [];
    let output = "";

    trackChildProcess(child, message => warnings.push(message), { drainTimeoutMs: 200 });
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.resume();

    const [code] = await once(child, "close");

    assert.equal(code, 0);
    assert.match(output, /PARENT_EXITING/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /output pipes remained open/);
});

test("Repeated Shell stop requests cancel a running process and allow another run", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-shell-stop-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    let output = "";
    let requested = false;
    let stopResults = [];

    const exit = await new Promise(resolve => {
        const result = shell.run({
            cwd,
            input: "Write-Output 'READY'; Start-Sleep -Seconds 15; Set-Content unexpected.txt 'unexpected'",
            onOutput(text) {
                output += text;

                if (!requested && output.includes("READY")) {
                    requested = true;
                    stopResults = [shell.stop(), shell.stop()];
                }
            },
            onExit: resolve
        });

        assert.equal(result.ok, true, result.error);
    });

    assert.equal(requested, true);
    assert.ok(stopResults.every(result => result.ok));
    assert.notEqual(exit.code, 0);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

    output = "";

    const next = await new Promise(resolve => {
        const result = shell.run({
            cwd, input: "Write-Output 'RECOVERED'",
            onOutput(text) { output += text; },
            onExit: resolve
        });

        assert.equal(result.ok, true, result.error);
    });

    assert.equal(next.code, 0);
    assert.match(output, /RECOVERED/);
});