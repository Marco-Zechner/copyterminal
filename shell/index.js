const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const { createPowerShellRun, attachPowerShellStreams } = require("./powershell");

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

    const streams = attachPowerShellStreams(childProcess, onOutput);

    childProcess.on("error", error => onOutput(`\r\n[Process error] ${error.message}\r\n`, { stream: "agent" }));
    childProcess.on("close", (code, signal) => {
        const diagnosticError = streams.finish();
        powerShellRun.cleanup();
        finish(childProcess, { code: code === 0 && diagnosticError ? 1 : code, signal });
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
