const { runAsync } = require("./run");
const { createSnapshot } = require("./document");
const { createWorkerDispatch } = require("./worker-dispatch");

function verifyResult(result, original) {
    if (!result || typeof result.ok !== "boolean") {
        throw new Error("Invalid Hotfix execution result.");
    }

    const hasSource = Object.hasOwn(result, "proposedSource");

    if (!result.ok) {
        if (result.changed || hasSource) {
            throw new Error("Failed Hotfix returned an applicable proposal.");
        }

        return result;
    }

    if (result.originalHash !== original.hash) {
        throw new Error("Hotfix original document hash mismatch.");
    }

    if (result.changed === true) {
        if (!hasSource || typeof result.proposedSource !== "string") {
            throw new Error("Missing Hotfix document proposal.");
        }

        const proposed = createSnapshot(result.proposedSource);

        if (proposed.hash !== result.proposedHash || proposed.source === original.source) {
            throw new Error("Invalid Hotfix document proposal hash or content.");
        }
    } else if (result.changed !== false || hasSource || result.proposedHash !== original.hash) {
        throw new Error("Invalid unchanged Hotfix result.");
    }

    return result;
}

function createWorkerController() {
    let active = null;

    function start({ input, agentSource, onOutput, onExit } = {}) {
        if (active) {
            return { ok: false, error: "A Hotfix execution is already running." };
        }

        if (typeof input !== "string" || typeof agentSource !== "string") {
            return { ok: false, error: "Hotfix input and Agent source must be text." };
        }

        if (typeof onOutput !== "function" || typeof onExit !== "function") {
            return { ok: false, error: "Hotfix execution requires output and exit handlers." };
        }

        let original;

        try {
            original = createSnapshot(agentSource);
        } catch (error) {
            return { ok: false, error: error.message };
        }

        const controller = new AbortController();
        const workers = createWorkerDispatch();
        const state = { controller, workers };

        active = state;

        function failure(error) {
            const cancelled = controller.signal.aborted;

            return {
                ok: false,
                changed: false,
                cancelled,
                code: cancelled ? null : 1,
                signal: cancelled ? "stopped" : null,
                originalHash: original.hash,
                error: error?.message || String(error)
            };
        }

        // Yield before beginning so start() returns its acceptance result
        // before any output or completion callback can be delivered.
        setImmediate(async () => {
            let result;

            try {
                result = await runAsync({
                    input,
                    agentSource: original.source,
                    signal: controller.signal,
                    onOutput
                }, workers.dispatch);

                // A cancelled lifecycle already returns a complete failure
                // result. Preserve its outcomes and execution statistics.
                result = verifyResult(result, original);
            } catch (error) {
                result = failure(error);

                try {
                    const text = `\r\n[Hotfix interrupted] ${result.error}\r\nWorking-copy changes discarded. No document proposal returned.\r\n`;

                    onOutput(text, {
                        stream: "ui",
                        kind: "structural",
                        processedText: text
                    });
                } catch (outputError) {
                    result.outputError = outputError.message;
                }
            } finally {
                await workers.close();
            }

            // Stop can arrive after lifecycle completion or while the final
            // worker is settling. Revoke publication without losing the
            // completed execution record.
            if (controller.signal.aborted && !result.cancelled) {
                const { proposedSource, proposedHash, ...completed } = result;

                result = {
                    ...completed,
                    ...failure(controller.signal.reason),
                    errors: [
                        ...(completed.errors ?? []),
                        controller.signal.reason?.message ?? "Hotfix execution stopped."
                    ]
                };

                try {
                    const text = "\r\nHotfix stopped before publication. Working-copy changes discarded.\r\n";

                    onOutput(text, {
                        stream: "ui",
                        kind: "structural",
                        processedText: text
                    });
                } catch (outputError) {
                    result.outputError = outputError.message;
                }
            }

            if (active === state) active = null;

            onExit(result);
        });

        return { ok: true };
    }

    function stop() {
        if (!active) {
            return { ok: false, error: "No Hotfix execution is running." };
        }

        if (!active.controller.signal.aborted) {
            active.controller.abort(new Error("Hotfix execution stopped."));
        }

        return { ok: true };
    }

    return Object.freeze({
        start, stop,
        isActive: () => active !== null
    });
}

module.exports = { createWorkerController };