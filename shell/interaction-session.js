const { randomUUID } = require("node:crypto");
const { MAX_INPUT_BYTES } = require("./process-input");
const { createPromptDetector } = require("./prompt-detector");

const MAX_TRANSCRIPT_CHARS = 64 * 1024;
const UPDATE_INTERVAL_MS = 50;

function failure(error) {
    return { ok: false, error };
}

function createInteractionRun({ owner, mode, cwd, publish, stop }) {
    let current = null;
    let finished = false;

    function snapshot(session, type) {
        return {
            type,
            id: session.id,
            mode,
            cwd,
            identity: session.identity,
            active: session.active,
            inputOpen: session.inputOpen,
            inputClosedReason: session.inputClosedReason,
            promptReason: session.promptReason,
            transcript: session.transcript,
            omittedChars: session.omittedChars
        };
    }

    function deliver(session, type) {
        try {
            publish(snapshot(session, type));
        } catch (error) {
            // A disappearing renderer must not prevent process cleanup.
            console.warn(`Unable to deliver interaction state: ${error.message}`);
        }
    }

    function cancelUpdate(session) {
        if (session.timer !== null) {
            clearTimeout(session.timer);
            session.timer = null;
        }
    }

    function update(session) {
        cancelUpdate(session);

        if (current === session && session.active) {
            deliver(session, "update");
        }
    }

    function scheduleUpdate(session) {
        if (session.timer !== null) return;

        session.timer = setTimeout(() => {
            session.timer = null;

            if (current === session && session.active) {
                deliver(session, "update");
            }
        }, UPDATE_INTERVAL_MS);
    }

    function appendOutput(session, text) {
        if (current !== session || !session.active || typeof text !== "string" || !text.length) return;

        let combined = session.transcript + text;

        if (combined.length > MAX_TRANSCRIPT_CHARS) {
            let removed = combined.length - MAX_TRANSCRIPT_CHARS;

            // Do not retain half of a UTF-16 surrogate pair.
            const first = combined.charCodeAt(removed);

            if (first >= 0xDC00 && first <= 0xDFFF) removed++;

            combined = combined.slice(removed);
            session.omittedChars += removed;
        }

        session.transcript = combined;
        scheduleUpdate(session);
    }

    function closeInput(session, reason) {
        if (current !== session || !session.active || !session.inputOpen) return;

        session.inputOpen = false;
        session.detector.dispose();
        session.inputClosedReason = String(reason || "Process input is closed.");

        update(session);
    }

    function closeSession(session) {
        if (current !== session || !session.active) return;

        cancelUpdate(session);
        session.detector.dispose();

        session.active = false;
        session.inputOpen = false;
        session.inputClosedReason ||= "Process has finished.";

        // Invalidate ownership before publishing the final snapshot.
        current = null;

        deliver(session, "close");
    }

    function attach(capability, identity = {}) {
        if (finished) throw new Error("Interaction run has finished.");
        if (current) throw new Error("An interactive process is already attached.");

        if (!capability || typeof capability.send !== "function" || typeof capability.end !== "function") {
            throw new Error("Invalid process input capability.");
        }

        const session = {
            id: randomUUID(),
            capability,
            identity: Object.freeze({
                sectionId: identity.sectionId ?? null,
                toolId: identity.toolId ?? null,
                toolName: identity.toolName ?? mode,
                cwd: identity.cwd ?? cwd
            }),
            active: true,
            inputOpen: true,
            inputClosedReason: null,
            inputPending: false,
            promptReason: null,
            detector: null,
            transcript: "",
            omittedChars: 0,
            timer: null
        };

        session.detector = createPromptDetector({
            onPrompt: reason => {
                if (current !== session || !session.active || !session.inputOpen) return;

                session.promptReason = reason;
                update(session);
            }
        });

        current = session;
        deliver(session, "open");

        return Object.freeze({
            output: text => {
                appendOutput(session, text);

                if (current === session && session.active && session.inputOpen) {
                    session.detector.observe(text);
                }
            },
            inputClosed: reason => closeInput(session, reason),
            close: () => closeSession(session)
        });
    }

    async function operate(sender, request) {
        if (sender !== owner) {
            return failure("This window does not own the interactive execution.");
        }

        const session = current;

        if (finished || !session || !session.active ||
            typeof request?.id !== "string" || request.id !== session.id) {

            return failure("This interactive process is no longer active.");
        }

        try {
            if (request.action === "stop") {
                return await stop();
            }

            if (request.action !== "send" && request.action !== "end") {
                return failure("Unknown interactive process operation.");
            }

            if (!session.inputOpen) {
                return failure(session.inputClosedReason || "Process input is closed.");
            }

            if (session.inputPending) {
                return failure("A process input operation is already pending.");
            }

            if (request.action === "send") {
                const value = request.value;

                if (typeof value !== "string" || !value.length) {
                    return failure("Process input must be a nonempty string.");
                }

                if (value.length > MAX_INPUT_BYTES || Buffer.byteLength(value, "utf8") > MAX_INPUT_BYTES) {
                    return failure(`Process input exceeds ${MAX_INPUT_BYTES} UTF-8 bytes.`);
                }

                if (request.echo !== undefined && typeof request.echo !== "boolean") {
                    return failure("Invalid local echo option.");
                }

                session.inputPending = true;
                session.detector.reset();

                try {
                    // Append before forwarding so the response cannot appear
                    // before the submitted input in the popup transcript.
                    if (request.echo === true) appendOutput(session, value);

                    const result = await session.capability.send(value, request.echo === true);

                    if (!result.ok && request.echo === true) {
                        appendOutput(session, "[Input delivery failed]\r\n");
                    }

                    return result;
                } catch (error) {
                    if (request.echo === true) {
                        appendOutput(session, "[Input delivery failed]\r\n");
                    }

                    throw error;
                } finally {
                    session.inputPending = false;
                }
            }

            session.inputPending = true;
            session.detector.reset();

            try {
                const result = await session.capability.end();

                if (result.ok) {
                    closeInput(session, "Process input has been closed.");
                }

                return result;
            } finally {
                session.inputPending = false;
            }
        } catch (error) {
            return failure(error.message || String(error));
        }
    }

    function finish() {
        if (finished) return;

        finished = true;

        if (current) closeSession(current);
    }

    return Object.freeze({ attach, operate, finish });
}

module.exports = {
    createInteractionRun,
    MAX_TRANSCRIPT_CHARS,
    UPDATE_INTERVAL_MS
};