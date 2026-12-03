const { spawn } = require("node:child_process");
const { trackChildProcess } = require("../../shell/process-lifecycle");
const { createProcessInput } = require("../../shell/process-input");
const { createInteractionOutput } = require("../../shell/interaction-output");
const os = require("node:os");

const { createPowerShellRun, attachPowerShellStreams } = require("../../shell/powershell");
const { getPowerShellRuntime } = require("../../shell/runtime");
const { success, failure } = require("./tool-result");

function createProcessTool(name) {
    let active = null;

    function terminate(record) {
        if (active !== record || record.cancelled) return;

        record.cancelled = true;
        record.input?.invalidate(`${name} execution was cancelled.`);
        record.lifecycle.stop();
    }

    function run(script, context, header) {
        if (active) return failure(`A ${name} tool is already running.`);
        if (typeof script !== "string") return failure(`${name} requires a script.`);

        const nativeInteraction = context.nativeInteraction === true;

        if (nativeInteraction && typeof context.onInputReady !== "function") {
            return failure("Native interactive execution requires an input handler.");
        }

        const signal = context.signal;
        const onOutput = context.onOutput ?? (() => {});
        const cwd = context.cwd?.trim() || os.homedir();

        if (signal?.aborted) return failure(`${name} was cancelled before starting.`);

        if (header) onOutput(header, { kind: "structural" });

        let prepared;
        let current;

        try {
            const runtime = getPowerShellRuntime();

            prepared = createPowerShellRun(script, {
                nativeInteraction, rejectDirectRg: name === "exec"
            });

            current = spawn(runtime.executable, prepared.args, {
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
            input: null,
            processError: null,
            lifecycle: trackChildProcess(current, message => {
                onOutput(`[Process warning] ${message}\r\n`, {
                    kind: "structural", processLifecycleWarning: true
                });
            })
        };

        active = record;

        return new Promise(resolve => {
            let interaction = null;
            const interactionOutput = createInteractionOutput(onOutput);

            const streams = attachPowerShellStreams(current, onOutput, (text, source) => {
                context.onTestOutput?.(text, source);
                interactionOutput.observe(text);
                interaction?.output?.(text);
            });
            const abort = () => terminate(record);

            current.on("error", error => {
                record.processError ||= error.message;
            });

            current.once("close", async (code, processSignal) => {
                await record.lifecycle.waitForTermination();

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

                record.input?.invalidate();
                interaction?.close?.();

                if (active === record) active = null;

                onOutput(`${interactionOutput.exitSeparator()}[${name} exit ${code ?? processSignal ?? "unknown"}]\r\n`, { kind: "structural" });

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
                if (!record.cancelled && typeof context.onInputReady === "function") {
                    record.input = createProcessInput(current, {
                        onClosed: reason => interaction?.inputClosed?.(reason),
                        onLineSubmitted: interactionOutput.lineSubmitted
                    });

                    const capability = Object.freeze({
                        ...record.input.capability,
                        terminate: () => {
                            if (active !== record || record.cancelled ||
                                current.exitCode !== null || current.signalCode !== null) {
                                return { ok: false, error: "This process can no longer be terminated." };
                            }

                            terminate(record);

                            return { ok: true };
                        }
                    });

                    interaction = context.onInputReady(capability);
                } else if (!record.cancelled) {
                    current.stdin.end();
                }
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