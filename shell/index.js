const { spawn, execFile } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const fs = require("node:fs");
const { createPowerShellRun } = require("./powershell");

const DEFAULT_CWD = "C:\\Users\\marco";

let child = null;
let exitCallback = null;

function finish(processRef, result) {
    if (child !== processRef) return;

    child = null;

    const callback = exitCallback;
    exitCallback = null;

    callback?.(result);
}

function run({ input, cwd, onOutput, onExit }) {
    if (child) return { ok: false, error: "A shell process is already running." };

    const workingDirectory = cwd?.trim() || DEFAULT_CWD;

    try {
        if (!fs.statSync(workingDirectory).isDirectory()) {
            return { ok: false, error: "Root folder is not a directory." };
        }
    } catch {
        return { ok: false, error: `Root folder does not exist: ${workingDirectory}` };
    }

    const powerShellRun = createPowerShellRun(input);
    let childProcess;

    try {
        childProcess = spawn("powershell.exe", powerShellRun.args, {
            cwd: workingDirectory,
            env: powerShellRun.env,
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"]
        });
    } catch (error) {
        powerShellRun.cleanup();
        return { ok: false, error: error.message };
    }

    child = childProcess;
    exitCallback = onExit;

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    childProcess.stdout.on("data", chunk => {
        const text = stdoutDecoder.write(chunk);
        if (text) onOutput(text, { stream: "processed" });
    });

    childProcess.stderr.on("data", chunk => {
        const text = stderrDecoder.write(chunk);
        if (text) onOutput(text, { stream: "raw" });
    });

    childProcess.on("error", error => onOutput(`\r\n[Process error] ${error.message}\r\n`, { stream: "agent" }));
    childProcess.on("close", (code, signal) => {
        const stdoutTail = stdoutDecoder.end();
        const stderrTail = stderrDecoder.end();

        if (stdoutTail) onOutput(stdoutTail, { stream: "processed" });
        if (stderrTail) onOutput(stderrTail, { stream: "raw" });

        powerShellRun.cleanup();
        finish(childProcess, { code, signal });
    });

    childProcess.stdin.on("error", error => {
        if (error.code !== "EPIPE") onOutput(`\r\n[Input error] ${error.message}\r\n`, { stream: "agent" });
    });

    childProcess.stdin.end();

    return { ok: true };
}

function stop() {
    if (!child) return { ok: false, error: "No shell process is running." };

    const current = child;

    if (current.pid) {
        execFile("taskkill.exe", ["/PID", String(current.pid), "/T", "/F"], { windowsHide: true }, error => {
            if (error && child === current) current.kill();
        });
    } else {
        current.kill();
    }

    return { ok: true };
}

module.exports = { run, stop };
