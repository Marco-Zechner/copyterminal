const { spawn, execFile } = require("node:child_process");
const os = require("node:os");

const { createPowerShellRun, attachPowerShellStreams } = require("../../shell/powershell");
const { success, failure } = require("./tool-result");

function createProcessTool(name) {
    let active = null;

    function terminate(record) {
        if (active !== record || record.cancelled) return;

        record.cancelled = true;

        const current = record.child;

        function fallback() {
            if (active !== record || current.exitCode !== null || current.signalCode !== null) return;

            try {
                current.kill();
            } catch (error) {
                record.processError ||= error.message;
            }
        }

        if (current.pid && process.platform === "win32") {
            try {
                execFile("taskkill.exe", ["/PID", String(current.pid), "/T", "/F"], { windowsHide: true }, error => {
                    if (error) fallback();
                });
            } catch {
                fallback();
            }
        } else {
            fallback();
        }
    }

    function run(script, context, header) {
        if (active) return failure(`A ${name} tool is already running.`);
        if (typeof script !== "string") return failure(`${name} requires a script.`);

        const signal = context.signal;
        const onOutput = context.onOutput ?? (() => {});
        const cwd = context.cwd?.trim() || os.homedir();

        if (signal?.aborted) return failure(`${name} was cancelled before starting.`);

        if (header) onOutput(header, { kind: "structural" });

        let prepared;
        let current;

        try {
            prepared = createPowerShellRun(script);

            current = spawn("powershell.exe", prepared.args, {
                cwd,
                env: prepared.env,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"]
            });
        } catch (error) {
            let message = error.message;

            try {
                prepared?.cleanup();
            } catch (cleanupError) {
                message += `; cleanup failed: ${cleanupError.message}`;
            }

            return failure(message);
        }

        const record = {
            child: current,
            cancelled: false,
            processError: null
        };

        active = record;

        return new Promise(resolve => {
            const streams = attachPowerShellStreams(current, onOutput);
            const abort = () => terminate(record);

            current.on("error", error => {
                record.processError ||= error.message;
            });

            current.once("close", (code, processSignal) => {
                signal?.removeEventListener("abort", abort);

                let diagnosticError = null;
                let cleanupError = null;

                try {
                    diagnosticError = streams.finish();
                } catch (error) {
                    record.processError ||= error.message;
                }

                try {
                    prepared.cleanup();
                } catch (error) {
                    cleanupError = `Temporary script cleanup failed: ${error.message}`;
                }

                if (active === record) active = null;

                onOutput(`[${name} exit ${code ?? processSignal ?? "unknown"}]\r\n`, { kind: "structural" });

                const error = record.cancelled
                    ? `${name} was cancelled.`
                    : record.processError || diagnosticError ||
                        (code !== 0 ? `${name} exit ${code ?? processSignal ?? "unknown"}` : null) ||
                        cleanupError;

                resolve(error ? failure(error, undefined, code) : success(undefined, code));
            });

            current.stdin.on("error", error => {
                if (error.code !== "EPIPE") {
                    record.processError ||= error.message;
                }
            });

            signal?.addEventListener("abort", abort, { once: true });

            if (signal?.aborted) abort();

            try {
                current.stdin.end();
            } catch (error) {
                record.processError ||= error.message;
                terminate(record);
            }
        });
    }

    function stop() {
        if (!active) return failure(`No ${name} tool is running.`);

        terminate(active);

        return success();
    }

    return { run, stop };
}

module.exports = { createProcessTool };