const { spawn, execFile } = require("node:child_process");
const { toolCall } = require("../file-utils");
const { createPowerShellRun } = require("../../../shell/powershell");

let child = null;

function run(args, context) {
    if (child) throw new Error("A PowerShell tool is already running.");

    const script = args.script ?? "";
    const cwd = context.cwd?.trim() || "C:\\Users\\marco";

    context.onOutput(toolCall("pwsh") + `${script.split(/\r\n|\r|\n/).length} lines - ${script.length} char\r\n`);

    const powerShellRun = createPowerShellRun(script);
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
        throw error;
    }

    child = current;

    return new Promise((resolve, reject) => {
        current.stdout.on("data", chunk => context.onOutput(chunk.toString("utf8")));
        current.stderr.on("data", chunk => context.onOutput(chunk.toString("utf8")));

        current.on("error", error => {
            if (child === current) child = null;
            reject(error);
        });

        current.on("close", (code, signal) => {
            if (child === current) child = null;
            powerShellRun.cleanup();
            context.onOutput(`[pwsh exit ${code ?? signal ?? "unknown"}]\r\n`);
            resolve();
        });

        current.stdin.on("error", error => {
            if (error.code !== "EPIPE") context.onOutput(`[pwsh input error] ${error.message}\r\n`);
        });

        current.stdin.end();
    });
}

function stop() {
    if (!child) return { ok: false, error: "No PowerShell tool is running." };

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
