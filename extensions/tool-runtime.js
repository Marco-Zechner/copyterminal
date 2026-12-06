const path = require("node:path");

const { spawnManagedProcess, trackChildProcess } = require("../shell/process-lifecycle");
const { failure } = require("../agent/tools/tool-result");
const { inspectToolDefinition, normalizeToolInvocation } = require("./tool-definition");
const { normalizeResult } = require("./tool-worker");

const WORKER_PATH = path.join(__dirname, "tool-worker.js");

function createWorkerEnvironment() {
    const env = { ...process.env };

    // Remove inherited Node startup options and avoid duplicate
    // case-insensitive environment keys on Windows.
    for (const key of Object.keys(env)) {
        if (["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key.toUpperCase())) {
            delete env[key];
        }
    }

    env.ELECTRON_RUN_AS_NODE = "1";

    return env;
}

function readWorkerMessage(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)
        || Object.keys(message).length !== 2 || message.type !== "result"
        || !Object.hasOwn(message, "result")) {
        throw new Error("Invalid dynamic tool worker message.");
    }

    return normalizeResult(message.result);
}

function executeWorker(request, context, executable) {
    const { cwd, signal, onOutput, onTestOutput } = context;

    if (signal?.aborted) {
        return Promise.resolve(failure("Dynamic tool was cancelled before starting."));
    }

    let child;

    try {
        child = spawnManagedProcess(executable, [WORKER_PATH], {
            cwd,
            env: createWorkerEnvironment(),
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe", "ipc"]
        });
    } catch (error) {
        return Promise.resolve(failure(error));
    }

    return new Promise(resolve => {
        let cancelled = false;
        let processError = null;
        let result = null;
        let closed = false;

        const lifecycle = trackChildProcess(child, message => {
            try {
                onOutput(`[Process warning] ${message}\r\n`, {
                    kind: "structural", processLifecycleWarning: true
                });
            } catch (error) {
                processError ||= error.message;
            }
        });

        function stopProcess() {
            if (!closed && child.exitCode === null && child.signalCode === null) {
                lifecycle.stop();
            }
        }

        function reportError(error) {
            processError ||= error?.message || String(error);
            stopProcess();
        }

        function abort() {
            if (cancelled) return;

            cancelled = true;
            stopProcess();
        }

        function emitContent(text, source) {
            if (cancelled || processError || !text.length) return;

            try {
                if (source !== undefined) onTestOutput?.(text, source);

                onOutput(text, { kind: "content" });
            } catch (error) {
                reportError(error);
            }
        }

        for (const source of ["stdout", "stderr"]) {
            const stream = child[source];

            stream.setEncoding("utf8");
            stream.on("data", text => emitContent(text, source));
            stream.on("error", reportError);
        }

        child.on("error", reportError);

        child.on("message", message => {
            if (cancelled || processError) return;

            try {
                if (result !== null) {
                    throw new Error("Dynamic tool worker returned multiple results.");
                }

                result = readWorkerMessage(message);
            } catch (error) {
                reportError(error);
            }
        });

        child.once("close", async (code, processSignal) => {
            closed = true;

            await lifecycle.waitForTermination();

            try {
                if (cancelled || signal?.aborted) {
                    resolve(failure("Dynamic tool was cancelled."));
                } else if (processError) {
                    resolve(failure(processError));
                } else if (code !== 0 || processSignal !== null) {
                    resolve(failure(
                        `Dynamic tool worker exited with ${code ?? processSignal ?? "unknown status"}.`,
                        undefined, code
                    ));
                } else if (result === null) {
                    resolve(failure("Dynamic tool worker exited without returning a result."));
                } else {
                    // The Agent processor forbids streaming content and also
                    // returning content. Publish the final tool output here.
                    const { output, ...completion } = result;

                    if (output !== undefined) emitContent(output);

                    if (cancelled || signal?.aborted) {
                        resolve(failure("Dynamic tool was cancelled."));
                    } else if (processError) {
                        resolve(failure(processError));
                    } else {
                        resolve(completion);
                    }
                }
            } finally {
                signal?.removeEventListener("abort", abort);
            }
        });

        signal?.addEventListener("abort", abort, { once: true });

        if (signal?.aborted) abort();

        if (!cancelled) {
            try {
                child.send(request, error => {
                    if (error && !cancelled && !closed) reportError(error);
                });
            } catch (error) {
                reportError(error);
            }
        }
    });
}

// Internal execution primitive. Callers must establish user approval,
// current bundle identity and authorization before invoking this function.
// It is deliberately not exposed through renderer IPC or Agent registration.
async function runDynamicTool(entry, rawArgs, payload, context, { executable = process.execPath } = {}) {
    try {
        if (!context || typeof context.cwd !== "string" || !path.isAbsolute(context.cwd)
            || context.cwd.includes("\0")) {
            throw new Error("Dynamic tool execution requires an absolute project directory.");
        }

        if (typeof context.onOutput !== "function") {
            throw new Error("Dynamic tool execution requires an output callback.");
        }

        if (typeof executable !== "string" || !path.isAbsolute(executable)) {
            throw new Error("Dynamic tool execution requires an absolute runtime executable.");
        }

        if (context.signal?.aborted) {
            return failure("Dynamic tool was cancelled before starting.");
        }

        const definition = await inspectToolDefinition(entry);

        if (!definition.platforms.includes(process.platform)) {
            throw new Error(`Dynamic tool is unavailable on platform: ${process.platform}.`);
        }

        const invocation = normalizeToolInvocation(definition, rawArgs, payload);

        if (context.signal?.aborted) {
            return failure("Dynamic tool was cancelled before starting.");
        }

        return await executeWorker({
            entrypoint: path.join(entry.directory, definition.entrypoint),
            args: invocation.args,
            payload: invocation.payload
        }, context, executable);
    } catch (error) {
        return failure(error);
    }
}

module.exports = { runDynamicTool };