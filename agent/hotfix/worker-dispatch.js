const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");

const MAX_TIMER_DELAY = 2147483647;

function timeoutError() {
    const error = new Error("Section deadline exceeded.");
    error.code = "HOTFIX_SECTION_TIMEOUT";
    return error;
}

function createWorkerDispatch() {
    let current = null;
    let pending = null;
    let sequence = 0;
    let closed = false;

    function createWorker() {
        const worker = new Worker(path.join(__dirname, "worker.js"));

        const state = {
            worker,
            exited: false,
            termination: null,
            error: null,
            exitPromise: null
        };

        state.exitPromise = new Promise(resolve => {
            worker.once("exit", code => {
                state.exited = true;

                if (current === state) current = null;

                if (pending?.state === state) {
                    const request = pending;
                    request.finish(null, request.interruption ?? state.error ??
                        new Error(`Hotfix tool worker exited unexpectedly (code ${code}).`));
                }

                resolve(code);
            });
        });

        worker.on("error", error => {
            state.error = error;
            void terminate(state);
        });

        worker.on("message", message => {
            const request = pending;

            if (!request || request.state !== state || request.interruption) return;

            if (message?.id !== request.id) {
                request.interrupt(new Error("Unexpected Hotfix worker response identity."));
                return;
            }

            if (request.signal?.aborted) {
                request.interrupt(request.signal.reason ?? new Error("Hotfix execution stopped."));
                return;
            }

            if (performance.now() >= request.deadline) {
                request.interrupt(timeoutError());
                return;
            }

            if (typeof message.error === "string") {
                request.finish(null, new Error(message.error));
            } else if (message.result && typeof message.result === "object") {
                request.finish(message.result);
            } else {
                request.interrupt(new Error("Invalid Hotfix worker response."));
            }
        });

        current = state;
        return state;
    }

    function terminate(state) {
        if (state.exited) return state.exitPromise;

        if (!state.termination) {
            state.termination = Promise.resolve().then(() => state.worker.terminate())
                .catch(error => {
                    state.error ??= error;
                });
        }

        // The execution lock must not be released merely because
        // termination was requested. Wait for actual worker exit.
        return state.exitPromise;
    }

    async function dispatch(request) {
        if (closed) throw new Error("Hotfix worker dispatch is closed.");
        if (pending) throw new Error("Concurrent Hotfix tool dispatch is forbidden.");

        const signal = request.context.signal;
        const deadline = request.deadline ?? Infinity;

        signal?.throwIfAborted();

        if (performance.now() >= deadline) {
            throw timeoutError();
        }

        if (current?.termination) {
            await current.exitPromise;
        }

        signal?.throwIfAborted();

        if (closed) throw new Error("Hotfix worker dispatch is closed.");
        if (performance.now() >= deadline) throw timeoutError();

        const state = current ?? createWorker();
        const id = ++sequence;

        return new Promise((resolve, reject) => {
            let timer = null;
            let finished = false;

            function finish(result, error = null) {
                if (finished) return;
                finished = true;

                clearTimeout(timer);
                signal?.removeEventListener("abort", onAbort);

                if (pending === activeRequest) pending = null;

                if (error) reject(error);
                else resolve(result);
            }

            function interrupt(error) {
                if (finished || activeRequest.interruption) return;

                activeRequest.interruption = error;
                clearTimeout(timer);

                void terminate(state);
            }

            function onAbort() {
                interrupt(signal.reason ?? new Error("Hotfix execution stopped."));
            }

            function scheduleDeadline() {
                if (!Number.isFinite(deadline)) return;

                const remaining = deadline - performance.now();

                if (remaining <= 0) {
                    interrupt(timeoutError());
                    return;
                }

                timer = setTimeout(scheduleDeadline, Math.min(MAX_TIMER_DELAY, Math.max(1, Math.ceil(remaining))));
            }

            const activeRequest = {
                id, state, signal, deadline,
                interruption: null,
                finish, interrupt
            };

            pending = activeRequest;

            signal?.addEventListener("abort", onAbort, { once: true });

            if (signal?.aborted) {
                onAbort();
                return;
            }

            scheduleDeadline();

            if (activeRequest.interruption) return;

            try {
                state.worker.postMessage({
                    id,
                    type: request.type,
                    args: request.args,
                    source: request.snapshot.source,
                    hash: request.snapshot.hash,
                    validCodeBlock: request.context.validCodeBlock
                });
            } catch (error) {
                interrupt(error);
            }
        });
    }

    async function close() {
        closed = true;

        if (pending) {
            pending.interrupt(new Error("Hotfix worker dispatch closed."));
        }

        if (current) await terminate(current);
    }

    return Object.freeze({ dispatch, close });
}

module.exports = { createWorkerDispatch };