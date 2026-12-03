const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { trackChildProcess } = require("./process-lifecycle");
const { createProcessInput } = require("./process-input");
const { createInteractionOutput } = require("./interaction-output");
const { createTestResultCapture } = require("../test-results/capture");
const fs = require("node:fs");
const os = require("node:os");
const { createPowerShellRun, attachPowerShellStreams } = require("./powershell");
const { getPowerShellRuntime } = require("./runtime");

const DEFAULT_CWD = os.homedir();

let child = null;
let exitCallback = null;
let activeLifecycle = null;
let activeInput = null;
let stopRequested = false;
let activeTelemetry = null;

function getExecutionSnapshot() {
    const current = activeTelemetry;

    if (!current) return null;

    const now = performance.now();
    const elapsedMs = Math.max(0, now - current.startedAt);

    return {
        runId: current.runId,
        mode: "shell",
        phase: stopRequested ? "stopping" : current.finishing ? "finishing" : "running",
        elapsedMs,
        nativeInteraction: current.nativeInteraction,
        counts: null,
        section: null,
        tool: current.finishing ? null : {
            id: "shell",
            name: "shell",
            ordinal: null,
            preview: "",
            elapsedMs,
            hasOutput: current.lastOutputAt !== null,
            silenceMs: Math.max(0, now - (current.lastOutputAt ?? current.startedAt)),
            terminationRequested: false
        }
    };
}

function finish(processRef, result) {
    if (child !== processRef) return;

    child = null;
    activeTelemetry = null;
    activeLifecycle = null;
    activeInput?.invalidate();
    activeInput = null;
    stopRequested = false;

    const callback = exitCallback;
    exitCallback = null;

    callback?.(result);
}

function run({ input, cwd, onOutput, onExit, onInputReady, nativeInteraction = false }) {
    if (child) return { ok: false, error: "A shell process is already running." };

    if (nativeInteraction && typeof onInputReady !== "function") {
        return { ok: false, error: "Native interactive execution requires an input handler." };
    }

    const workingDirectory = cwd?.trim() || DEFAULT_CWD;

    try {
        if (!fs.statSync(workingDirectory).isDirectory()) {
            return { ok: false, error: "Root folder is not a directory." };
        }
    } catch {
        return { ok: false, error: `Root folder does not exist: ${workingDirectory}` };
    }

    let powerShellRun;
    let childProcess;

    try {
        const runtime = getPowerShellRuntime();

        powerShellRun = createPowerShellRun(input, { nativeInteraction });

        childProcess = spawn(runtime.executable, powerShellRun.args, {
            cwd: workingDirectory,
            env: powerShellRun.env,
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"]
        });
    } catch (error) {
        let message = error.message;

        try {
            powerShellRun?.cleanup();
        } catch (cleanupError) {
            message += `; cleanup failed: ${cleanupError.message}`;
        }

        return { ok: false, error: message };
    }

    child = childProcess;
    exitCallback = onExit;
    stopRequested = false;

    const telemetry = {
        runId: randomUUID(),
        startedAt: performance.now(),
        lastOutputAt: null,
        nativeInteraction: nativeInteraction === true,
        finishing: false
    };

    activeTelemetry = telemetry;

    const testResultCapture = createTestResultCapture();
    activeLifecycle = trackChildProcess(childProcess, message => {
        onOutput(`\r\n[Process warning] ${message}\r\n`, { stream: "agent", kind: "warning" });
    });

    let interaction = null;
    const interactionOutput = createInteractionOutput(onOutput);

    const streams = attachPowerShellStreams(childProcess, onOutput, (text, source) => {
        if (activeTelemetry === telemetry && text.length) {
            telemetry.lastOutputAt = performance.now();
        }

        testResultCapture.push(text, source);
        interactionOutput.observe(text);
        interaction?.output?.(text);
    });

    let inputSetupError = null;

    childProcess.on("error", error => onOutput(`\r\n[Process error] ${error.message}\r\n`, { stream: "agent", kind: "error" }));
    childProcess.on("close", async (code, signal) => {
        telemetry.finishing = true;

        // The parent can close before taskkill reports whether
        // termination of its descendants was successful.
        await activeLifecycle.waitForTermination();

        let diagnosticError = null;

        try {
            diagnosticError = streams.finish();
        } catch (error) {
            diagnosticError = error.message;
        }

        try {
            powerShellRun.cleanup();
        } catch (error) {
            diagnosticError ||= error.message;
            onOutput(`\r\n[Cleanup error] ${error.message}\r\n`, { stream: "agent", kind: "error" });
        } finally {
            const exitCode = code === 0 && (diagnosticError || inputSetupError) ? 1 : code;

            interaction?.close?.();

            const testResults = testResultCapture.finish({
                exitCode,
                signal,
                interrupted: stopRequested
            });

            finish(childProcess, {
                code: exitCode,
                signal,
                ...(testResults ? { testResults } : {})
            });
        }
    });

    childProcess.stdin.on("error", error => {
        if (error.code !== "EPIPE") onOutput(`\r\n[Input error] ${error.message}\r\n`, { stream: "agent", kind: "error" });
    });

    try {
        if (typeof onInputReady === "function") {
            activeInput = createProcessInput(childProcess, {
                onClosed: reason => interaction?.inputClosed?.(reason),
                onLineSubmitted: interactionOutput.lineSubmitted
            });

            interaction = onInputReady(activeInput.capability, {
                toolName: "shell",
                cwd: workingDirectory
            });
        } else {
            childProcess.stdin.end();
        }
    } catch (error) {
        inputSetupError = error.message;
        onOutput(`\r\n[Input setup error] ${error.message}\r\n`, { stream: "agent", kind: "error" });
        stop();
    }

    return { ok: true };
}

function stop() {
    if (!child) return { ok: false, error: "No shell process is running." };

    stopRequested = true;
    activeInput?.invalidate("Shell execution was stopped.");
    activeLifecycle.stop();

    return { ok: true };
}

module.exports = { run, stop, getExecutionSnapshot };
