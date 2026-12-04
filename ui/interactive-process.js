(() => {
    "use strict";

    const $ = id => document.getElementById(id);
    const api = window.copyTerminal;

    const option = $("executionInputPolicy");
    const opener = $("interactionButton");
    const panel = $("interactiveProcessPanel");
    const hideButton = $("interactiveProcessHide");
    const identity = $("interactiveProcessIdentity");
    const root = $("interactiveProcessRoot");
    const omitted = $("interactiveProcessOmitted");
    const output = $("interactiveProcessOutput");
    const transcript = $("interactiveProcessTranscript");
    const echoOption = $("interactiveProcessEcho");
    const header = panel.querySelector(".interactive-process-header");
    const resizeHandle = $("interactiveProcessResize");
    const form = $("interactiveProcessForm");
    const input = $("interactiveProcessInput");
    const sendButton = $("interactiveProcessSend");
    const eofButton = $("interactiveProcessEOF");
    const stopButton = $("interactiveProcessStop");
    const terminateButton = $("interactiveProcessTerminate");
    const deadlinePanel = $("interactiveProcessDeadline");
    const deadlineStatus = $("interactiveDeadlineStatus");
    const deadlineAllowance = $("interactiveDeadlineAllowance");
    const deadlineButton = $("interactiveDeadlineToggle");
    const status = $("interactiveProcessState");
    const errorLabel = $("interactiveProcessError");

    const MAX_INPUT_BYTES = 64 * 1024;

    let current = null;
    let accepting = false;
    let hiddenByUser = false;
    let pending = null;
    let stopping = false;
    let terminationPendingId = null;
    let deadlineRequest = null;
    let actionError = "";
    let stopHandler = id => api.stopInteraction(id);

    function isTerminating() {
        return !!current?.active &&
            (current.terminationRequested === true || terminationPendingId === current.id);
    }

    function canSend() {
        return !!current?.active && current.inputOpen && !pending && !stopping && !isTerminating();
    }

    function canTerminate() {
        return !!current?.active && current.mode === "agent" &&
            current.canTerminate === true && !stopping && !isTerminating();
    }

    function deadlineAvailable() {
        return !!current?.active && current.mode === "agent" &&
            current.inputOpen && current.deadline?.finite === true &&
            !stopping && !isTerminating();
    }

    function deadlineActionPending() {
        return !!deadlineRequest && deadlineRequest.action !== "deadline-state";
    }

    function canAdjustDeadline() {
        if (!deadlineAvailable() || pending || deadlineActionPending()) return false;

        const deadline = current.deadline;

        return deadline.remainingMs > 0 &&
            (deadline.paused || deadline.pauseRemainingMs > 0);
    }

    function formatDuration(ms) {
        if (!Number.isFinite(ms)) return "--:--";

        const seconds = Math.max(0, Math.ceil(ms / 1000));
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const part = value => String(value).padStart(2, "0");

        return hours > 0
            ? `${hours}:${part(minutes % 60)}:${part(seconds % 60)}`
            : `${part(minutes)}:${part(seconds % 60)}`;
    }

    function renderDeadline() {
        const available = deadlineAvailable();

        deadlinePanel.hidden = !available;
        deadlineButton.disabled = !canAdjustDeadline();

        if (!available) {
            deadlineStatus.textContent = "";
            deadlineAllowance.textContent = "";
            deadlineButton.textContent = "Pause timeout";
            delete deadlinePanel.dataset.paused;
            return;
        }

        const deadline = current.deadline;

        deadlinePanel.dataset.paused = String(deadline.paused);

        deadlineStatus.textContent = deadline.paused
            ? `Timeout paused · ${formatDuration(deadline.remainingMs)} remaining`
            : `Timeout · ${formatDuration(deadline.remainingMs)} remaining`;

        deadlineAllowance.textContent = `Pause allowance: ${formatDuration(deadline.pauseRemainingMs)}`;

        deadlineButton.textContent = deadline.paused
            ? "Resume timeout"
            : "Pause timeout";
    }

    function render() {
        const active = !!current?.active;
        const inputOpen = active && current.inputOpen;

        opener.disabled = !current;
        opener.dataset.active = String(active);
        opener.setAttribute("aria-expanded", String(!panel.hidden));

        input.hidden = !inputOpen;
        input.disabled = !canSend();
        echoOption.disabled = !canSend();

        const inputType = echoOption.checked ? "text" : "password";

        if (input.type !== inputType) input.type = inputType;

        sendButton.disabled = !canSend();
        eofButton.disabled = !canSend();
        stopButton.disabled = !active || stopping;

        terminateButton.hidden = current?.mode !== "agent";
        terminateButton.disabled = !canTerminate();

        renderDeadline();

        panel.dataset.state = inputOpen ? "open" : "closed";

        errorLabel.hidden = !actionError;
        errorLabel.textContent = actionError;

        if (!current) {
            identity.textContent = "";
            root.textContent = "";
            omitted.hidden = true;
            omitted.textContent = "";
            transcript.textContent = "";
            status.textContent = "No active process";
            return;
        }

        const details = current.identity ?? {};
        const mode = current.mode === "agent" ? "Agent" : "Shell";

        identity.textContent = [
            mode,
            current.mode === "agent" ? details.toolName : null,
            details.sectionId,
            details.toolId
        ].filter(Boolean).join(" · ");

        root.textContent = details.cwd || current.cwd || "(default working directory)";
        omitted.hidden = !current.omittedChars;
        omitted.textContent = current.omittedChars
            ? `${current.omittedChars.toLocaleString()} earlier transcript characters omitted`
            : "";

        // The popup is a plain-text view, not a terminal emulator.
        // Hide SGR styling sequences without modifying the source transcript.
        const display = current.transcript.replace(/\x1b\[[0-9;:]*m/g, "");

        if (transcript.textContent !== display) {
            const followTail = panel.hidden ||
                output.scrollHeight - output.clientHeight - output.scrollTop <= 24;

            const scrollTop = output.scrollTop;

            transcript.textContent = display;

            if (followTail) {
                output.scrollTop = output.scrollHeight;
            } else {
                output.scrollTop = scrollTop;
            }
        }

        if (!active) {
            status.textContent = "Process finished";
        } else if (stopping) {
            status.textContent = "Stopping execution...";
        } else if (isTerminating()) {
            status.textContent = "Terminating tool...";
        } else if (!inputOpen) {
            status.textContent = current.inputClosedReason || "Stdin closed";
        } else if (pending === "send") {
            status.textContent = "Sending input...";
        } else if (pending === "end") {
            status.textContent = "Closing stdin...";
        } else {
            status.textContent = "Stdin open";
        }
    }

    const PANEL_MARGIN = 8;
    const MIN_PANEL_WIDTH = 340;
    const MIN_PANEL_HEIGHT = 280;

    let movement = null;

    function clamp(value, minimum, maximum) {
        return Math.max(minimum, Math.min(maximum, value));
    }

    function viewportSize() {
        return {
            width: Math.max(1, window.innerWidth - PANEL_MARGIN * 2),
            height: Math.max(1, window.innerHeight - PANEL_MARGIN * 2)
        };
    }

    function setGeometry(left, top, width, height) {
        const viewport = viewportSize();

        width = clamp(width, Math.min(MIN_PANEL_WIDTH, viewport.width), viewport.width);
        height = clamp(height, Math.min(MIN_PANEL_HEIGHT, viewport.height), viewport.height);

        left = clamp(left, PANEL_MARGIN, PANEL_MARGIN + viewport.width - width);
        top = clamp(top, PANEL_MARGIN, PANEL_MARGIN + viewport.height - height);

        Object.assign(panel.style, {
            left: `${left}px`,
            top: `${top}px`,
            width: `${width}px`,
            height: `${height}px`,
            right: "auto",
            bottom: "auto"
        });
    }

    function clampPanel() {
        if (panel.hidden) return;

        const rect = panel.getBoundingClientRect();

        setGeometry(rect.left, rect.top, rect.width, rect.height);
    }

    function startMovement(event, kind) {
        if (panel.hidden || movement || event.button !== 0 ||
            event.target.closest("button, input, label")) return;

        const rect = panel.getBoundingClientRect();

        movement = {
            pointerId: event.pointerId,
            kind,
            x: event.clientX,
            y: event.clientY,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            target: event.currentTarget
        };

        panel.dataset.moving = "true";

        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Window-level handlers also support uncaptured pointer events.
        }

        event.preventDefault();
    }

    function movePanel(event) {
        if (!movement || event.pointerId !== movement.pointerId) return;

        const dx = event.clientX - movement.x;
        const dy = event.clientY - movement.y;

        if (movement.kind === "drag") {
            setGeometry(
                movement.left + dx, movement.top + dy,
                movement.width, movement.height
            );
        } else {
            const availableWidth = window.innerWidth - PANEL_MARGIN - movement.left;
            const availableHeight = window.innerHeight - PANEL_MARGIN - movement.top;

            setGeometry(
                movement.left, movement.top,
                Math.min(movement.width + dx, availableWidth),
                Math.min(movement.height + dy, availableHeight)
            );
        }
    }

    function stopMovement(event) {
        if (!movement || (event && event.pointerId !== movement.pointerId)) return;

        const previous = movement;
        movement = null;

        delete panel.dataset.moving;

        if (previous.target.hasPointerCapture(previous.pointerId)) {
            previous.target.releasePointerCapture(previous.pointerId);
        }
    }

    header.addEventListener("pointerdown", event => startMovement(event, "drag"));
    resizeHandle.addEventListener("pointerdown", event => startMovement(event, "resize"));

    window.addEventListener("pointermove", movePanel);
    window.addEventListener("pointerup", stopMovement);
    window.addEventListener("pointercancel", stopMovement);
    window.addEventListener("blur", () => stopMovement());

    header.addEventListener("lostpointercapture", stopMovement);
    resizeHandle.addEventListener("lostpointercapture", stopMovement);

    window.addEventListener("resize", clampPanel);

    function show() {
        if (!current) return;

        hiddenByUser = false;
        panel.hidden = false;
        clampPanel();
        render();
        output.scrollTop = output.scrollHeight;

        void requestDeadline("deadline-state");

        if (!input.disabled) input.focus({ preventScroll: true });
        else hideButton.focus({ preventScroll: true });
    }

    function hide() {
        stopMovement();

        const restoreFocus = panel.contains(document.activeElement);

        hiddenByUser = true;
        panel.hidden = true;
        render();

        if (restoreFocus && !opener.disabled) {
            opener.focus({ preventScroll: true });
        }
    }

    function beginRun(enabled) {
        stopMovement();

        deadlineRequest = null;
        terminationPendingId = null;
        current = null;
        accepting = enabled === true;
        hiddenByUser = false;
        pending = null;
        stopping = false;
        actionError = "";
        input.value = "";
        panel.hidden = true;
        render();
    }

    function finishRun() {
        accepting = false;
        deadlineRequest = null;
        terminationPendingId = null;

        const wasActive = !!current?.active;

        if (current) {
            current = {
                ...current,
                active: false,
                inputOpen: false
            };
        }

        pending = null;
        stopping = false;
        input.value = "";
        render();

        // Fallback when execution ends without a separate close event.
        if (wasActive && !panel.hidden) hide();
    }

    function maybeOpenForPrompt() {
        if (!current?.active || !current.inputOpen || !panel.hidden || hiddenByUser) return;

        if (typeof current.promptReason !== "string" || !current.promptReason) return;

        show();
    }

    function receive(snapshot) {
        if (!accepting || !snapshot || typeof snapshot.id !== "string" ||
            typeof snapshot.transcript !== "string") return;

        if (snapshot.type === "open") {
            if (current?.id === snapshot.id) return;
            if (current?.active) return;

            stopMovement();

            current = snapshot;
            pending = null;
            stopping = false;
            deadlineRequest = null;
            terminationPendingId = null;
            hiddenByUser = false;
            actionError = "";
            input.value = "";
            panel.hidden = true;

            render();
            maybeOpenForPrompt();

            return;
        }

        if (!current || current.id !== snapshot.id || !current.active) return;

        if (snapshot.type !== "update" && snapshot.type !== "close") return;

        current = snapshot;

        if (!current.inputOpen || !current.active) {
            input.value = "";
        }

        if (!current.active) {
            pending = null;
            stopping = false;
            deadlineRequest = null;
            terminationPendingId = null;

            // Keep the final transcript, but return the workspace to the user.
            // Hiding also releases active drag/resize operations.
            hide();
        } else {
            render();

            if (snapshot.type === "update") maybeOpenForPrompt();
        }
    }

    async function operate(action) {
        if (!current?.active) return;

        if (action === "stop") {
            if (stopping) return;
            stopping = true;
        } else {
            if (!canSend()) return;
            pending = action;
        }

        const id = current.id;
        const draft = input.value;
        const value = draft + (api.platform === "linux" ? "\n" : "\r\n");
        const echo = echoOption.checked;

        actionError = "";

        if (action === "send" && new TextEncoder().encode(value).length > MAX_INPUT_BYTES) {
            pending = null;
            actionError = `Input exceeds ${MAX_INPUT_BYTES.toLocaleString()} UTF-8 bytes.`;
            render();
            return;
        }

        if (action === "send") input.value = "";

        render();

        try {
            let result;

            if (action === "send") {
                result = await api.sendInteractionInput(id, value, echo);
            } else if (action === "end") {
                result = await api.endInteractionInput(id);
            } else {
                result = await stopHandler(id);
            }

            // An operation on a finished process must never affect its successor.
            if (current?.id !== id || !current.active) return;

            if (!result?.ok) {
                throw new Error(result?.error || "Interaction operation failed.");
            }

            if (action === "send") input.value = "";

            if (action === "end") {
                current = {
                    ...current,
                    inputOpen: false,
                    inputClosedReason: "Process input has been closed."
                };

                input.value = "";
            }
        } catch (error) {
            if (current?.id !== id || !current.active) return;

            actionError = error.message || String(error);

            if (action === "send" && current.inputOpen) input.value = draft;
            if (action === "stop") stopping = false;
        } finally {
            if (current?.id === id && current.active) {
                if (action !== "stop") pending = null;
                render();

                if (action === "send" && !panel.hidden && !input.disabled) {
                    input.focus({ preventScroll: true });
                }
            }
        }
    }

    async function requestDeadline(action) {
        const reading = action === "deadline-state";

        if (reading) {
            if (panel.hidden || !deadlineAvailable() || deadlineRequest) return;
        } else {
            if (!canAdjustDeadline()) return;
        }

        // An explicit action supersedes an outstanding read. Its reply
        // must not overwrite the state of this action or a later process.
        const request = { id: current.id, action };

        deadlineRequest = request;

        if (!reading) {
            actionError = "";
            render();
        }

        function isCurrentRequest() {
            return deadlineRequest === request &&
                current?.id === request.id && deadlineAvailable();
        }

        try {
            const operation = reading
                ? api.getInteractionDeadline
                : action === "pause-deadline"
                    ? api.pauseInteractionDeadline
                    : api.resumeInteractionDeadline;

            const result = await operation(request.id);

            if (!isCurrentRequest()) return;

            if (!result?.ok || result.deadline?.finite !== true) {
                throw new Error(result?.error || "Unable to update section timeout.");
            }

            current = { ...current, deadline: result.deadline };
        } catch (error) {
            if (isCurrentRequest() && !reading) {
                actionError = error.message || String(error);
            }
        } finally {
            if (deadlineRequest === request) {
                deadlineRequest = null;

                if (current?.id === request.id && current.active) {
                    render();
                }
            }
        }
    }

    deadlineButton.addEventListener("click", () => {
        if (!canAdjustDeadline()) return;

        void requestDeadline(current.deadline.paused
            ? "resume-deadline"
            : "pause-deadline");
    });

    // No transcript polling, and no deadline IPC while the popup is hidden.
    // The main process remains responsible for enforcing the actual clock.
    window.setInterval(() => void requestDeadline("deadline-state"), 500);

    async function terminateTool() {
        if (!canTerminate()) return;

        const id = current.id;

        terminationPendingId = id;
        actionError = "";
        render();

        try {
            const result = await api.terminateInteraction(id);

            if (current?.id !== id || !current.active) return;

            if (!result?.ok) {
                throw new Error(result?.error || "Tool termination failed.");
            }

            // The request is accepted, but the original tool still owns
            // execution until its process tree and cleanup have settled.
            current = {
                ...current,
                terminationRequested: true,
                canTerminate: false,
                inputOpen: false
            };

            input.value = "";
        } catch (error) {
            if (current?.id !== id || !current.active) return;

            actionError = error.message || String(error);
        } finally {
            if (terminationPendingId === id) {
                terminationPendingId = null;
            }

            if (current?.id === id && current.active) {
                render();
            }
        }
    }

    terminateButton.addEventListener("click", () => void terminateTool());

    opener.addEventListener("click", () => {
        if (current?.active) {
            // Viewing is advisory and must never block opening the popup.
            void api.viewInteraction(current.id).catch(() => {});
        }

        show();
    });
    hideButton.addEventListener("click", hide);

    panel.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            hide();
        }
    });

    form.addEventListener("submit", event => {
        event.preventDefault();
        void operate("send");
    });

    input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            void operate("send");
        }
    });

    input.addEventListener("input", () => {
        output.scrollTop = output.scrollHeight;
    });

    output.addEventListener("click", event => {
        if (event.target === input || input.disabled) return;

        // Preserve selection when the user is copying terminal output.
        if (window.getSelection()?.isCollapsed === false) return;

        input.focus({ preventScroll: true });
    });

    echoOption.addEventListener("change", () => {
        render();

        if (!input.disabled) input.focus({ preventScroll: true });
    });

    eofButton.addEventListener("click", () => void operate("end"));
    stopButton.addEventListener("click", () => void operate("stop"));

    api.onInteraction(receive);

    window.InteractiveProcess = Object.freeze({
        isEnabled: () => option.value === "auto",
        setOptionDisabled: value => { option.disabled = !!value; },
        setStopHandler: handler => { stopHandler = handler; },
        beginRun,
        finishRun
    });

    render();
})();