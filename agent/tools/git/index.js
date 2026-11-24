const { spawn, execFile } = require("node:child_process");
const { toolCall } = require("../file-utils");
const { createPowerShellRun, attachPowerShellStreams } = require("../../../shell/powershell");
let child = null;
function run(command, context) {
    command = String(command ?? "").trim();
    const call = toolCall("git", command);
    context.onOutput(call);
    if (!command) {
        context.onOutput("[git error] Missing Git command.\r\n");
        return { ok: false, error: "Missing Git command." };
    }
    if (child) {
        context.onOutput("[git error] Another Git command is already running.\r\n");
        return Promise.reject(new Error("Another Git command is already running."));
    }
    const cwd = context.cwd?.trim() || "C:\\Users\\marco";
    const powerShellRun = createPowerShellRun(`git ${command}\r\n`);
    return new Promise(resolve => {
        let current;
        try {
            current = spawn("powershell.exe", powerShellRun.args, {
                cwd,
                env: powerShellRun.env,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"]
            });
        } catch (error) {
            powerShellRun.cleanup();
            context.onOutput(`[git error] ${error.message}\r\n`);
            resolve({ ok: false, error: error.message });
            return;
        }
        child = current;
        const streams = attachPowerShellStreams(current, context.onOutput);
        let processError = null;
        current.on("error", error => {
            processError = error.message;
            context.onOutput(`[git error] ${error.message}\r\n`);
        });
        current.on("close", (code, signal) => {
            const diagnosticError = streams.finish();
            if (child === current) child = null;
            powerShellRun.cleanup();
            context.onOutput(`[git exit ${code ?? signal ?? "unknown"}]\r\n`);
            // Resolving here ensures the Agent processor cannot start
            // the next tool until this Git process has actually exited.
            const error = processError || diagnosticError || (code !== 0 ? `Git exit ${code ?? signal ?? "unknown"}` : null);
            resolve(error ? { ok: false, error } : { ok: true });
        });
        current.stdin.on("error", error => {
            if (error.code !== "EPIPE") {
                processError = error.message;
                context.onOutput(`[git input error] ${error.message}\r\n`);
            }
        });
        current.stdin.end();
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