const { execFile } = require("node:child_process");

function trackChildProcess(child, onWarning = () => {}, { drainTimeoutMs = 2000 } = {}) {
    let closed = false;
    let stopping = false;
    let drainTimer = null;

    function hasExited() {
        return closed || child.exitCode !== null || child.signalCode !== null;
    }

    child.once("exit", () => {
        if (closed) return;

        drainTimer = setTimeout(() => {
            if (closed) return;

            onWarning("The process exited, but its output pipes remained open. Closing inherited output pipes.");

            child.stdout?.destroy();
            child.stderr?.destroy();
        }, drainTimeoutMs);
    });

    child.once("close", () => {
        closed = true;
        clearTimeout(drainTimer);
    });

    function fallback(reason) {
        if (hasExited()) return;

        if (reason) {
            onWarning(`Process-tree termination failed: ${reason}. Trying direct process termination.`);
        }

        try {
            if (!child.kill() && !hasExited()) {
                onWarning("Direct process termination failed. Execution remains locked until the process exits.");
            }
        } catch (error) {
            onWarning(`Direct process termination failed: ${error.message}`);
        }
    }

    function stop() {
        if (closed || stopping) return;

        stopping = true;

        if (hasExited()) return;

        if (process.platform !== "win32" || !child.pid) {
            fallback();
            return;
        }

        try {
            execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
                windowsHide: true, timeout: 3000, maxBuffer: 64 * 1024
            }, error => {
                if (error) fallback(error.message);
            });
        } catch (error) {
            fallback(error.message);
        }
    }

    return { stop };
}

module.exports = { trackChildProcess };