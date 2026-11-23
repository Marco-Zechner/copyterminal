const { spawn, execFile } = require("node:child_process");
const { toolCall } = require("../file-utils");
let child = null;
function run(command, context) {
    command = String(command ?? "").trim();
    const call = toolCall("git", command);
    context.onOutput(call);
    if (!command) {
        context.onOutput("[git error] Missing Git command.\r\n");
        return;
    }
    if (child) {
        context.onOutput("[git error] Another Git command is already running.\r\n");
        return Promise.reject(new Error("Another Git command is already running."));
    }
    const cwd = context.cwd?.trim() || "C:\\Users\\marco";
    return new Promise(resolve => {
        let current;
        try {
            current = spawn("powershell.exe", [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "-"
            ], {
                cwd,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"]
            });
        } catch (error) {
            context.onOutput(`[git error] ${error.message}\r\n`);
            resolve();
            return;
        }
        child = current;
        current.stdout.on("data", chunk => context.onOutput(chunk.toString("utf8")));
        current.stderr.on("data", chunk => context.onOutput(chunk.toString("utf8")));
        current.on("error", error => {
            context.onOutput(`[git error] ${error.message}\r\n`);
        });
        current.on("close", (code, signal) => {
            if (child === current) child = null;
            context.onOutput(`[git exit ${code ?? signal ?? "unknown"}]\r\n`);
            // Resolving here ensures the Agent processor cannot start
            // the next tool until this Git process has actually exited.
            resolve();
        });
        current.stdin.on("error", error => {
            if (error.code !== "EPIPE") {
                context.onOutput(`[git input error] ${error.message}\r\n`);
            }
        });
        current.stdin.end(`git ${command}\r\n`);
    });
}
function stop() {
    if (!child) return { ok: false, error: "No Git command is running." };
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