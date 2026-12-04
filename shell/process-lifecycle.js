const { execFile, spawn } = require("node:child_process");

// Only processes launched here may be targeted as Linux process groups.
// A detached Linux child is the leader of its own session and group.
const managedGroups = new WeakMap();

function spawnManagedProcess(executable, args, options) {
    const child = spawn(executable, args, process.platform === "linux"
        ? { ...options, detached: true } : options);

    if (process.platform === "linux" && Number.isSafeInteger(child.pid) && child.pid > 1) {
        managedGroups.set(child, child.pid);
    }

    return child;
}

function trackChildProcess(child, onWarning = () => {}, {
    drainTimeoutMs = 2000, execute = execFile, platform = process.platform
} = {}) {
    let closed = false;
    let stopping = false;
    let drainTimer = null;
    let termination = null;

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
        if (reason) {
            onWarning(
                `Process-tree termination failed: ${reason}. ` +
                "Some descendant processes may still be running."
            );
        }

        // Never attempt another PID-based tree termination after
        // the tracked parent has exited.
        if (hasExited()) return;

        if (reason) {
            onWarning("Trying direct termination of the tracked parent process.");
        }

        try {
            if (!child.kill() && !hasExited()) {
                onWarning("Direct process termination failed. Execution remains locked until the process exits.");
            }
        } catch (error) {
            onWarning(`Direct process termination failed: ${error.message}. Execution remains locked until the process exits.`);
        }
    }

    function stop() {
        if (closed || stopping) return;

        stopping = true;

        if (hasExited()) {
            onWarning("The parent process has already exited. Remaining descendants cannot be safely targeted through it.");
            return;
        }

        if (platform === "linux" && managedGroups.has(child)) {
            const group = managedGroups.get(child);

            // Signal once, synchronously, while the tracked leader is live.
            // Never retry the numeric group ID after the leader exits.
            if (group !== child.pid || hasExited()) {
                onWarning("The managed process group is no longer safely identifiable.");
                return;
            }

            try {
                process.kill(-group, "SIGKILL");
            } catch (error) {
                fallback(error.message);
            }

            return;
        }

        if (platform !== "win32" || !child.pid) {
            fallback();
            return;
        }

        let resolveTermination;

        termination = new Promise(resolve => {
            resolveTermination = resolve;
        });

        let completed = false;

        function complete(error) {
            if (completed) return;
            completed = true;

            try {
                if (error) fallback(error.message);
            } finally {
                resolveTermination();
            }
        }

        try {
            execute("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
                windowsHide: true, timeout: 3000, maxBuffer: 64 * 1024
            }, complete);
        } catch (error) {
            complete(error);
        }
    }

    function waitForTermination() {
        return termination ?? Promise.resolve();
    }

    return { stop, waitForTermination };
}

module.exports = { spawnManagedProcess, trackChildProcess };