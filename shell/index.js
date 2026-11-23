const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");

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

    const childProcess = spawn("powershell.exe", [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "-"
    ], {
        cwd: workingDirectory,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
    });

    child = childProcess;
    exitCallback = onExit;

    childProcess.stdout.on("data", chunk => onOutput(chunk.toString("utf8")));
    childProcess.stderr.on("data", chunk => onOutput(chunk.toString("utf8")));

    childProcess.on("error", error => onOutput(`\r\n[Process error] ${error.message}\r\n`));
    childProcess.on("close", (code, signal) => finish(childProcess, { code, signal }));

    childProcess.stdin.on("error", error => {
        if (error.code !== "EPIPE") onOutput(`\r\n[Input error] ${error.message}\r\n`);
    });

    childProcess.stdin.end(input);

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
