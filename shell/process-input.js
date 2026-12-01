const MAX_INPUT_BYTES = 64 * 1024;

function failure(error) {
    return { ok: false, error };
}

function createProcessInput(child, { onClosed, onLineSubmitted } = {}) {
    const stdin = child.stdin;

    if (!stdin) {
        throw new Error("Process does not have an input stream.");
    }

    let state = "open";
    let closedReason = null;
    let pending = null;

    function notifyClosed() {
        try {
            onClosed?.(closedReason);
        } catch (error) {
            console.warn(`Unable to report process input closure: ${error.message}`);
        }
    }

    function invalidate(reason = "Process input is no longer available.") {
        if (state === "closed") return;

        state = "closed";
        closedReason = reason;

        if (pending) {
            const operation = pending;
            pending = null;

            operation.resolve(failure(reason));
        }

        notifyClosed();
    }

    function unavailableReason() {
        if (state === "closed") return closedReason;
        if (state === "ending") return "Process input is closing.";

        if (child.exitCode !== null || child.signalCode !== null ||
            stdin.destroyed || stdin.writableEnded || !stdin.writable) {

            invalidate();

            return closedReason;
        }

        return null;
    }

    function perform(kind, value, echo = false) {
        const unavailable = unavailableReason();

        if (unavailable) {
            return Promise.resolve(failure(unavailable));
        }

        if (pending) {
            return Promise.resolve(failure("A process input operation is already pending."));
        }

        return new Promise(resolve => {
            const operation = { resolve };
            pending = operation;

            if (kind === "end") state = "ending";

            function complete(error) {
                if (pending !== operation) return;

                if (error) {
                    invalidate(error.message || String(error));
                    return;
                }

                pending = null;

                if (kind === "end") {
                    state = "closed";
                    closedReason = "Process input has been closed.";
                    notifyClosed();
                }

                resolve({ ok: true });
            }

            try {
                if (kind === "end") {
                    stdin.end(complete);
                } else {
                    stdin.write(value, "utf8", complete);
                }
            } catch (error) {
                complete(error);
                return;
            }

            // Report an accepted line submission before returning to the
            // event loop. Do not wait for an asynchronous write acknowledgement:
            // the program's response could otherwise precede this notification.
            // A false return from write() indicates backpressure, not rejection.
            if (kind === "write" && state === "open" && /[\r\n]$/.test(value)) {
                try {
                    if (echo === true) {
                        onLineSubmitted?.(value);
                    } else {
                        onLineSubmitted?.();
                    }
                } catch (error) {
                    console.warn(`Unable to report submitted input line: ${error.message}`);
                }
            }
        });
    }

    function send(value, echo = false) {
        if (typeof value !== "string" || value.length === 0) {
            return Promise.resolve(failure("Process input must be a nonempty string."));
        }

        if (value.length > MAX_INPUT_BYTES || Buffer.byteLength(value, "utf8") > MAX_INPUT_BYTES) {
            return Promise.resolve(failure(`Process input exceeds ${MAX_INPUT_BYTES} UTF-8 bytes.`));
        }

        return perform("write", value, echo === true);
    }

    function end() {
        return perform("end");
    }

    child.once("exit", () => invalidate("Process has exited."));
    child.once("close", () => invalidate("Process has closed."));
    child.once("error", error => invalidate(error.message));

    stdin.on("error", error => invalidate(error.message));
    stdin.once("close", () => invalidate("Process input stream has closed."));

    const capability = Object.freeze({ send, end });

    return Object.freeze({ capability, invalidate });
}

module.exports = { createProcessInput, MAX_INPUT_BYTES };