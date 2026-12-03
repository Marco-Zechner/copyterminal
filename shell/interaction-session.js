const { randomUUID } = require("node:crypto");
const { MAX_INPUT_BYTES } = require("./process-input");
const { createPromptDetector } = require("./prompt-detector");

const MAX_TRANSCRIPT_CHARS = 64 * 1024;
const MAX_ARCHIVED_SESSIONS = 16;
const UPDATE_INTERVAL_MS = 50;

function failure(error) {
    return { ok: false, error };
}

function createInteractionRun({ owner, mode, cwd, publish, stop }) {
    let current = null;
    let finished = false;
    let lastInputState = null;

    function describeInput(session) {
        return {
            sectionId: session.identity.sectionId,
            toolId: session.identity.toolId,
            toolName: session.identity.toolName,
            active: session.active,
            inputOpen: session.inputOpen,
            terminationRequested: session.terminationRequested
        };
    }

    // Monitor polling must not copy transcripts, publish interaction
    // events, engage archived sessions or invoke process capabilities.
    function getInputSnapshot() {
        if (finished) return null;
        if (current) return describeInput(current);

        return lastInputState ? { ...lastInputState } : null;
    }

    const archivedSessions = [];
    let omittedSessions = 0;

    function getArchive() {
        return Object.freeze({
            sessions: Object.freeze([...archivedSessions]),
            omittedSessions
        });
    }

    function archiveSession(session) {
        if (!session.engaged && !session.promptReason) return;

        if (archivedSessions.length >= MAX_ARCHIVED_SESSIONS) {
            archivedSessions.shift();
            omittedSessions++;
        }

        // Retain transcript data only. Never retain process capabilities,
        // pending operations, timers, or references to a live session.
        archivedSessions.push(Object.freeze({
            id: session.id,
            mode,
            identity: session.identity,
            transcript: session.transcript,
            omittedChars: session.omittedChars,
            promptReason: session.promptReason,
            terminationRequested: session.terminationRequested,
            inputClosedReason: session.inputClosedReason
        }));
    }

    function getDeadlineState(session) {
        if (mode !== "agent" || !session.active || !session.inputOpen ||
            session.terminationRequested ||
            typeof session.capability.getDeadlineState !== "function" ||
            typeof session.capability.pauseDeadline !== "function" ||
            typeof session.capability.resumeDeadline !== "function") return null;

        const deadline = session.capability.getDeadlineState();

        return deadline?.finite === true ? deadline : null;
    }

    function resumeSessionDeadline(session) {
        // Closing input or the session must release a suspension even
        // when closure originates outside an explicit renderer operation.
        try {
            if (session.capability.getDeadlineState?.()?.paused === true) {
                session.capability.resumeDeadline?.();
            }
        } catch (error) {
            console.warn(`Unable to resume interaction deadline: ${error.message}`);
        }
    }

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
            canTerminate: mode === "agent" && session.active &&
                !session.terminationRequested &&
                typeof session.capability.terminate === "function",
            terminationRequested: session.terminationRequested,
            deadline: getDeadlineState(session),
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

        resumeSessionDeadline(session);
        update(session);
    }

    function closeSession(session) {
        if (current !== session || !session.active) return;

        cancelUpdate(session);
        session.detector.dispose();

        session.active = false;
        session.inputOpen = false;
        session.inputClosedReason ||= "Process has finished.";
        lastInputState = describeInput(session);

        // Invalidate ownership before publishing the final snapshot.
        current = null;

        resumeSessionDeadline(session);
        archiveSession(session);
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
            engaged: false,
            inputPending: false,
            terminationRequested: false,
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

        lastInputState = null;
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
            if (request.action === "view") {
                // Manual access is relevant even when the program's
                // prompt was not recognized or no input was submitted.
                session.engaged = true;
                return { ok: true };
            }

            if (request.action === "stop") {
                session.engaged = true;
                return await stop();
            }

            if (request.action === "terminate") {
                if (mode !== "agent" || typeof session.capability.terminate !== "function") {
                    return failure("Individual tool termination is unavailable.");
                }

                if (session.terminationRequested) {
                    return failure("Tool termination is already pending.");
                }

                const result = session.capability.terminate();

                if (result?.ok === true) {
                    session.engaged = true;
                    session.terminationRequested = true;
                    session.detector.dispose();
                    closeInput(session, "Interactive tool termination requested.");
                    update(session);
                }

                return result;
            }

            if (session.terminationRequested) {
                return failure("This interactive tool is being terminated.");
            }

            const deadlineOperation = ["deadline-state", "pause-deadline", "resume-deadline"]
                .includes(request.action);

            if (request.action !== "send" && request.action !== "end" && !deadlineOperation) {
                return failure("Unknown interactive process operation.");
            }

            if (!session.inputOpen) {
                return failure(session.inputClosedReason || "Process input is closed.");
            }

            if (deadlineOperation) {
                const deadline = getDeadlineState(session);

                if (!deadline) {
                    return failure("Section timeout controls are unavailable.");
                }

                // Reading the clock does not affect execution or reset
                // the suspension allowance.
                if (request.action === "deadline-state") {
                    return { ok: true, deadline };
                }

                if (session.inputPending) {
                    return failure("A process input operation is already pending.");
                }

                const result = request.action === "pause-deadline"
                    ? session.capability.pauseDeadline()
                    : session.capability.resumeDeadline();

                if (result?.ok === true) {
                    session.engaged = true;
                    update(session);
                }

                return result;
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

                session.engaged = true;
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

            session.engaged = true;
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
        if (!finished) {
            finished = true;

            if (current) closeSession(current);
        }

        return getArchive();
    }

    return Object.freeze({ attach, operate, finish, getInputSnapshot });
}

module.exports = {
    createInteractionRun,
    MAX_TRANSCRIPT_CHARS,
    MAX_ARCHIVED_SESSIONS,
    UPDATE_INTERVAL_MS
};