(function () {
    "use strict";

    const POLL_INTERVAL_MS = 250;
    const DELAYED_THRESHOLD_MS = 2000;
    const SILENCE_THRESHOLD_MS = 30000;

    function formatDuration(ms) {
        const seconds = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds / 60) % 60;
        const remainder = seconds % 60;
        const pad = value => String(value).padStart(2, "0");

        return hours > 0
            ? `${hours}:${pad(minutes)}:${pad(remainder)}`
            : `${pad(minutes)}:${pad(remainder)}`;
    }

    function createPollingController({
        fetchSnapshot, render,
        now = () => performance.now(),
        schedule = setInterval,
        cancel = clearInterval
    }) {
        let mode = null;
        let generation = 0;
        let timer = null;
        let pending = null;
        let lastFrame = null;

        function publish(frame) {
            lastFrame = frame;
            render(frame);
        }

        function tick() {
            if (!mode) return;

            if (pending) {
                if (now() - pending.startedAt >= DELAYED_THRESHOLD_MS &&
                    lastFrame?.status !== "delayed") {
                    publish({ status: "delayed", mode, snapshot: null });
                }

                return;
            }

            const request = {
                generation, mode,
                startedAt: now()
            };

            pending = request;

            void (async () => {
                let frame;

                try {
                    const result = await fetchSnapshot();

                    if (!result?.ok) {
                        frame = { status: "unavailable", snapshot: null };
                    } else if (result.snapshot) {
                        const snapshot = result.snapshot;

                        if (snapshot.mode !== request.mode ||
                            typeof snapshot.runId !== "string" ||
                            !snapshot.runId) {
                            frame = { status: "unavailable", snapshot: null };
                        } else {
                            frame = { status: "live", snapshot };
                        }
                    } else {
                        frame = {
                            status: result.finishing ? "finishing" : "waiting",
                            snapshot: null
                        };
                    }
                } catch {
                    frame = { status: "unavailable", snapshot: null };
                } finally {
                    if (pending === request) pending = null;
                }

                if (mode !== request.mode ||
                    generation !== request.generation) return;

                publish({ ...frame, mode });
            })();
        }

        function setRunning(nextMode) {
            const next = nextMode === "shell" || nextMode === "agent"
                ? nextMode : null;

            // The workspace can announce the same start more than once.
            if (next === mode) return;

            generation++;

            if (timer !== null) {
                cancel(timer);
                timer = null;
            }

            mode = next;

            if (!mode) {
                publish({ status: "idle", mode: null, snapshot: null });
                return;
            }

            publish({ status: "waiting", mode, snapshot: null });
            timer = schedule(tick, POLL_INTERVAL_MS);
            tick();
        }

        return Object.freeze({ setRunning });
    }

    function describeFrame(frame) {
        const snapshot = frame?.snapshot;
        const phaseNames = {
            preparing: "Preparing execution",
            running: "Running",
            "between-tools": "Between tools",
            "between-sections": "Between sections",
            cancelling: "Cancelling tool",
            stopping: "Stopping execution",
            finishing: "Finishing execution"
        };

        if (frame?.status !== "live" || !snapshot) {
            const labels = {
                idle: "",
                waiting: "Waiting for execution state",
                finishing: "Finishing execution",
                delayed: "Telemetry delayed",
                unavailable: "Telemetry unavailable"
            };

            return {
                hidden: !frame || frame.status === "idle",
                headline: labels[frame?.status] ?? "Telemetry unavailable",
                secondary: "",
                warning: frame?.status === "delayed"
                    ? "The execution backend has not responded recently. Current tool activity is unknown."
                    : frame?.status === "unavailable"
                        ? "Execution monitoring is temporarily unavailable."
                        : "",
                progress: null,
                details: null
            };
        }

        const { tool, section, counts } = snapshot;
        const phase = snapshot.phase === "cancelling" && tool?.skipRequested
            ? tool.skipRequested === "section" ? "Skipping section" : "Skipping tool"
            : phaseNames[snapshot.phase] ?? "Execution active";
        const isRunning = snapshot.phase === "running";

        const silent = Boolean(
            isRunning && tool && tool.silenceMs >= SILENCE_THRESHOLD_MS
        );

        const identity = tool
            ? snapshot.mode === "agent"
                ? `Tool ${tool.ordinal}/${counts?.requested ?? "?"} · ${tool.name}`
                : "Shell execution"
            : phase;

        const headline = tool && !isRunning
            ? `${phase} · ${identity}` : identity;

        let deadline = "Not applicable";

        if (section) {
            if (section.timedOut) {
                deadline = "Timed out";
            } else if (!section.deadline?.finite) {
                deadline = "Unlimited";
            } else if (section.deadline.paused) {
                deadline = `Paused · ${formatDuration(section.deadline.remainingMs)} remaining`;
            } else {
                deadline = `${formatDuration(section.deadline.remainingMs)} remaining`;
            }
        }

        const inputLabels = {
            open: "Open",
            closed: "Closed",
            starting: "Starting",
            unavailable: "Unavailable"
        };

        const progress = counts && counts.requested > 0 ? {
            value: Math.max(0, Math.min(counts.requested, counts.settled)),
            max: counts.requested
        } : null;

        return {
            hidden: false,
            headline,
            secondary: silent
                ? `Silent ${formatDuration(tool.silenceMs)}`
                : `Elapsed ${formatDuration(snapshot.elapsedMs)}`,
            warning: silent
                ? snapshot.inputState === "open"
                    ? "No recent output. The process may be computing or waiting for input."
                    : "No recent output. The operation may still be working."
                : "",
            progress,
            details: {
                section: section
                    ? section.title || (section.implicit ? "Implicit section" : "Untitled section")
                    : "",
                preview: tool?.preview ?? "",
                runElapsed: formatDuration(snapshot.elapsedMs),
                toolElapsed: tool ? formatDuration(tool.elapsedMs) : "—",
                activity: tool
                    ? `${tool.hasOutput ? "" : "No output yet · "}${formatDuration(tool.silenceMs)}`
                    : "—",
                deadline,
                input: inputLabels[snapshot.inputState] ?? "Unavailable",
                settled: counts ? `${counts.settled} / ${counts.requested}` : "—",
                outcomes: counts
                    ? `${counts.completed} successful · ${counts.failed} failed · ${counts.interrupted} interrupted · ${counts.skipped} skipped`
                    : ""
            }
        };
    }

    function initialize() {
        const $ = id => document.getElementById(id);
        const panel = $("executionMonitor");
        const container = $("executionMonitorContainer");
        const actions = $("executionMonitorActions");
        const skipTool = $("executionSkipTool");
        const skipSection = $("executionSkipSection");
        const skipStatus = $("executionMonitorSkipStatus");

        const skipController = window.ExecutionSkip.createSkipController({
            send: request => window.copyTerminal.requestExecutionSkip(request),
            render(view) {
                actions.hidden = view.hidden;
                skipTool.disabled = !view.toolEnabled;
                skipSection.disabled = !view.sectionEnabled;

                skipStatus.hidden = view.hidden || !view.message;
                skipStatus.classList.toggle("monitor-skip-error", view.error);
                text("executionMonitorSkipStatus", view.message);
            }
        });

        skipTool.addEventListener("click", () => void skipController.request("tool"));
        skipSection.addEventListener("click", () => void skipController.request("section"));

        function text(id, value) {
            const node = $(id);
            if (node.textContent !== value) node.textContent = value;
        }

        function render(frame) {
            const view = describeFrame(frame);

            panel.hidden = view.hidden;
            container.hidden = view.hidden;
            skipController.update(frame);

            if (view.hidden) return;

            panel.classList.toggle("monitor-warning", Boolean(view.warning));

            text("executionMonitorHeadline", view.headline);
            text("executionMonitorSecondary", view.secondary);

            const progress = $("executionMonitorProgress");

            progress.hidden = !view.progress;

            if (view.progress) {
                progress.max = view.progress.max;
                progress.value = view.progress.value;
            }

            const warning = $("executionMonitorWarning");

            warning.hidden = !view.warning;
            text("executionMonitorWarning", view.warning);

            $("executionMonitorDetails").hidden = !view.details;

            if (!view.details) return;

            const details = view.details;

            $("executionMonitorSection").hidden = !details.section;
            $("executionMonitorPreview").hidden = !details.preview;
            $("executionMonitorOutcomes").hidden = !details.outcomes;

            text("executionMonitorSection", details.section);
            text("executionMonitorPreview", details.preview);
            text("executionMonitorRunElapsed", details.runElapsed);
            text("executionMonitorToolElapsed", details.toolElapsed);
            text("executionMonitorActivity", details.activity);
            text("executionMonitorDeadline", details.deadline);
            text("executionMonitorInput", details.input);
            text("executionMonitorSettled", details.settled);
            text("executionMonitorOutcomes", details.outcomes);
        }

        return createPollingController({
            fetchSnapshot: () => window.copyTerminal.getExecutionSnapshot(),
            render
        });
    }

    const exports = {
        createPollingController, describeFrame, formatDuration,
        POLL_INTERVAL_MS, DELAYED_THRESHOLD_MS, SILENCE_THRESHOLD_MS
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = exports;
    }

    if (typeof window !== "undefined" && typeof document !== "undefined") {
        window.ExecutionMonitor = initialize();
    }
})();