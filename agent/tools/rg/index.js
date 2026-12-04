const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { resolveFile, toolCall } = require("../file-utils");
const { lstatTraversalRoot } = require("../directory-utils");
const { success, failure } = require("../tool-result");
const { spawnManagedProcess, trackChildProcess } = require("../../../shell/process-lifecycle");
const { normalizeRgArgs, buildRgArguments } = require("./arguments");

function resolveSearchTarget(requestedPath, cwd) {
    const target = resolveFile(requestedPath, cwd);
    const relative = path.relative(cwd, target);

    if (process.platform === "win32" && relative.includes(":")) {
        throw new Error("Alternate data streams are not supported.");
    }

    const stat = lstatTraversalRoot(target);

    if (stat.isSymbolicLink()) {
        throw new Error("The ripgrep search target is a symbolic link or junction.");
    }

    if (!stat.isDirectory() && !stat.isFile()) {
        throw new Error("Ripgrep requires a regular file or directory.");
    }

    return target;
}

// Use an explicit executable path. Do not rely on Windows implicitly
// searching the selected project directory for rg.exe.
function resolveRgExecutable(env = process.env) {
    const windows = process.platform === "win32";
    const executableName = windows ? "rg.exe" : "rg";
    const pathEntry = env.PATH ?? (windows ? env.Path ?? env.path : undefined) ?? "";

    for (const entry of pathEntry.split(path.delimiter)) {
        const directory = windows ? entry.trim().replace(/^"(.*)"$/, "$1") : entry;

        if (!path.isAbsolute(directory)) continue;

        const candidate = path.join(directory, executableName);

        try {
            if (!fs.statSync(candidate).isFile()) continue;
            if (!windows) fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
        } catch (error) {
            if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) {
                throw error;
            }
        }
    }

    throw new Error("Ripgrep was not found on PATH. Install ripgrep and restart CopyTerminal.");
}

function createRgTool({
    spawnProcess = spawnManagedProcess,
    findExecutable = resolveRgExecutable,
    trackProcess = trackChildProcess
} = {}) {
    let active = null;

    function terminate(record) {
        if (active !== record || record.cancelled) return;

        record.cancelled = true;
        record.lifecycle.stop();
    }

    function run(args, context = {}) {
        if (active) return failure("An rg tool is already running.");

        const signal = context.signal;
        const onOutput = context.onOutput ?? (() => {});
        const cwd = path.resolve(context.cwd?.trim() || os.homedir());
        const checkpoint = () => {
            context.checkpoint?.();
            signal?.throwIfAborted();
        };

        let options, target, executable, nativeArgs;

        try {
            checkpoint();

            options = normalizeRgArgs(args);
            target = resolveSearchTarget(options.path, cwd);
            nativeArgs = buildRgArguments(options, target);
            executable = findExecutable();

            if (typeof executable !== "string" || !path.isAbsolute(executable)) {
                throw new Error("Ripgrep executable resolution returned an invalid path.");
            }

            checkpoint();
        } catch (error) {
            return failure(error.message);
        }

        const header = toolCall("rg", Object.entries(args)
            .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`).join(" "));

        onOutput(header, { kind: "structural" });

        let child;

        try {
            child = spawnProcess(executable, nativeArgs, {
                cwd, windowsHide: true, shell: false,
                stdio: ["ignore", "pipe", "pipe"]
            });
        } catch (error) {
            return failure(error.message);
        }

        const record = {
            child, cancelled: false, processError: null,
            lifecycle: trackProcess(child, message => {
                onOutput(`[Process warning] ${message}\r\n`, {
                    kind: "structural", processLifecycleWarning: true
                });
            })
        };

        active = record;

        return new Promise(resolve => {
            const abort = () => terminate(record);

            let hasOutput = false;
            let endsWithNewline = true;

            for (const stream of ["stdout", "stderr"]) {
                child[stream].setEncoding("utf8");

                child[stream].on("data", text => {
                    if (!text.length) return;

                    hasOutput = true;
                    endsWithNewline = /[\r\n]$/.test(text);
                    onOutput(text, { stream });
                });

                child[stream].on("error", error => {
                    record.processError ||= error.message;
                    terminate(record);
                });
            }

            child.on("error", error => {
                record.processError ||= error.message;
            });

            child.once("close", async (code, processSignal) => {
                try {
                    await record.lifecycle.waitForTermination();
                } catch (error) {
                    record.processError ||= error.message;
                }

                signal?.removeEventListener("abort", abort);

                if (active === record) active = null;

                if (hasOutput && !endsWithNewline) {
                    onOutput("\r\n", { kind: "structural" });
                }

                const error = record.processError ||
                    (record.cancelled ? "rg was cancelled." : null) ||
                    (![0, 1].includes(code) || processSignal
                        ? `rg exit ${code ?? processSignal ?? "unknown"}` : null);

                if (!error && code === 1) {
                    onOutput("[NO MATCHES] Ripgrep found no matching lines.\r\n", {
                        kind: "structural"
                    });
                }

                onOutput(`[rg exit ${code ?? processSignal ?? "unknown"}]\r\n`, {
                    kind: "structural"
                });

                // Ripgrep's exit code 1 means no matches, not a failed
                // search. Preserve the native exit code in the transcript.
                resolve(error ? failure(error, undefined, code) : success(undefined, 0));
            });

            signal?.addEventListener("abort", abort, { once: true });

            if (signal?.aborted) abort();
        });
    }

    function stop() {
        if (!active) return failure("No rg tool is running.");

        terminate(active);

        return success();
    }

    return { run, stop };
}

const rg = createRgTool();

module.exports = {
    run: rg.run, stop: rg.stop,
    createRgTool, resolveSearchTarget, resolveRgExecutable
};