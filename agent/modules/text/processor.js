const path = require("node:path");
const os = require("node:os");
const { createSectionDeadline } = require("../../section-deadline");

const MAX_TIMER_DELAY = 2147483647;
const ROOT_GUARDS = new Set(["verify-root", "switch-root"]);

const { validateToolResult } = require("../../tools/tool-result");
const { normalizeSectionConfig } = require("../../section-config");
const { createOutputProcessor } = require("./output-processor");
const { getOutputLanguage } = require("../../output-language");
const { enumerate } = require("../../execution-identity");
const { createTestResultCapture } = require("../../../test-results/capture");
const { toolCall, ensureNewline } = require("../../tools/file-utils");


let activeRun = null;

function buildExecutionPlan(input, tools) {
    const sections = [];
    let section = null;
    let requestedToolCalls = 0;

    for (const invocation of enumerate(input)) {
        const { kind, id, module, moduleIndex, implicit } = invocation;

        if (kind === "section") {
            section = {
                id, moduleIndex, implicit,
                settings: normalizeSectionConfig(module?.args ?? {}),
                items: [], status: "pending"
            };

            sections.push(section);

            continue;
        }

        if (kind === "tool") {
            if (!Object.hasOwn(tools, module.type)) {
                throw new Error(`Unknown tool: ${module.type}`);
            }

            requestedToolCalls++;
        }

        section.items.push({ module, moduleIndex, id, status: "pending" });
    }

    return { sections, requestedToolCalls };
}

function getToolArguments(module) {
    switch (module.type) {
        case "write":
        case "patch":
            return { ...module.args, content: module.value };
        case "replace":
            return { ...module.args, oldContent: module.oldContent, newContent: module.newContent };
        case "overwrite-lines":
            return { ...module.args, content: module.value, expectedContent: module.expectedContent };
        case "pwsh":
            return { script: module.value };
        case "read":
        case "delete":
        case "tree":
        case "search":
        case "help":
        case "verify-root":
        case "switch-root":
        case "allowed-roots":
        case "copy-file":
            return module.args;
        default:
            return module.value;
    }
}

function yieldExecution() {
    return new Promise(resolve => setTimeout(resolve, 1));
}

function run({ input, cwd, tools, appVersion = "unknown", appStartedAt = "unknown", powerShellVersion, onOutput, onExit, getGitTracking, rootAuthorization, prepareGitTracking, onInputReady, onFileRegistered, nativeInteraction = false }) {
    if (nativeInteraction && typeof onInputReady !== "function") {
        return { ok: false, error: "Native interactive execution requires an input handler." };
    }
    if (activeRun) return { ok: false, error: "An agent process is already running." };
    if (!Array.isArray(input)) return { ok: false, error: "Invalid Agent module list." };

    let plan;

    try {
        plan = buildExecutionPlan(input, tools);
    } catch (error) {
        return { ok: false, error: error.message };
    }

    const startedAt = Date.now();
    let rootFolder = path.resolve(cwd?.trim() || os.homedir());
    const availableTools = Object.keys(tools);

    const stats = {
        requestedToolCalls: plan.requestedToolCalls,
        startedToolCalls: 0,
        returnedToolCalls: 0,
        failedToolCalls: 0,
        skippedToolCalls: 0,
        interruptedToolCalls: 0,
        timedOutSections: 0,
        unknownBlocks: 0,
        outputChars: 0
    };

    const state = {
        stopped: false,
        activeController: null,
        activeSection: null,
        finished: false
    };

    const outputProcessor = createOutputProcessor({ onOutput });
    const suppressedSummaries = [];

    function emit(value, countAsOutput = true, metadata = { stream: "agent" }) {
        const text = String(value ?? "");
        const info = metadata ?? { stream: "agent" };

        if (!text && !info.event && info.inputSubmission !== true) return;

        if (text && countAsOutput && info.stream !== "diagnostic" && !info.event) {
            stats.outputChars += text.length;
        }

        outputProcessor.write(text, {
            ...info,
            kind: info.kind ?? (countAsOutput ? "content" : "structural")
        });
    }

    function emitStructural(text, countAsOutput = true) {
        emit(text, countAsOutput, { stream: "agent", kind: "structural" });
    }

    function event(name, metadata = {}) {
        emit("", false, { stream: "ui", event: name, ...metadata });
    }

    function clearDeadlineTimer(section) {
        if (section.timer !== undefined) {
            clearTimeout(section.timer);
            section.timer = undefined;
        }
    }

    function remainingTime(section) {
        return section.clock.remainingTime();
    }

    function checkDeadline(section) {
        if (section.timedOut) return true;

        if (state.stopped || state.activeSection !== section || remainingTime(section) > 0) {
            return false;
        }

        section.timedOut = true;
        stats.timedOutSections++;

        clearDeadlineTimer(section);

        state.activeController?.abort(new Error("Section deadline exceeded."));

        return true;
    }

    function scheduleDeadline(section) {
        clearDeadlineTimer(section);

        if (!Number.isFinite(section.clock.deadline) ||
            state.stopped || state.activeSection !== section) return;

        if (checkDeadline(section)) return;

        // During suspension, wake up when the remaining pause allowance
        // expires. The clock then resumes the original deadline automatically.
        const delay = Math.min(MAX_TIMER_DELAY,
            Math.max(1, Math.ceil(section.clock.nextCheckDelay())));

        section.timer = setTimeout(() => {
            section.timer = undefined;
            scheduleDeadline(section);
        }, delay);
    }

    function startSection(section) {
        outputProcessor.beginSection(section.settings, section.id);

        state.activeSection = section;
        section.status = "running";
        section.timedOut = false;

        section.clock = createSectionDeadline(section.settings.timeout);

        scheduleDeadline(section);

        event("section-start", {
            sectionId: section.id,
            title: section.settings.title,
            settings: section.settings,
            implicit: section.implicit
        });
    }

    function endSection(section, status) {
        const outputStats = state.activeSection === section
            ? outputProcessor.endSection()
            : null;

        if (outputStats &&
            (outputStats.omittedChars || outputStats.truncatedLines) &&
            ["none", "indicator"].includes(outputStats.summaryMode)) {
            suppressedSummaries.push({
                sectionId: section.id,
                stats: outputStats
            });
        }

        clearDeadlineTimer(section);

        section.status = status;

        event("section-end", {
            sectionId: section.id,
            status,
            ...(outputStats ? { outputStats } : {})
        });

        if (state.activeSection === section) state.activeSection = null;
    }

    function endTool(section, item, status, error = null, exitCode) {
        if (item.status === "running") {
            outputProcessor.flush();
            outputProcessor.setContentLanguage(null);
            outputProcessor.setToolOwner(null);
        }

        item.status = status;

        if (status === "failed") stats.failedToolCalls++;
        if (status === "skipped") stats.skippedToolCalls++;
        if (status === "interrupted") stats.interruptedToolCalls++;

        const testResults = item.testResultCapture?.finish({
            exitCode,
            interrupted: status === "interrupted"
        });

        item.testResultCapture = null;

        event("tool-end", {
            sectionId: section.id,
            toolId: item.id,
            status,
            ...(error ? { error } : {}),
            ...(exitCode !== undefined ? { exitCode } : {}),
            ...(testResults ? { testResults } : {})
        });
    }

    function skipPendingItems(section, reason) {
        for (const item of section.items) {
            if (item.status !== "pending") continue;

            if (item.id) endTool(section, item, "skipped", reason);
            else item.status = "skipped";
        }
    }

    function skipPendingSections(reason) {
        for (const section of plan.sections) {
            if (section.status !== "pending") continue;

            skipPendingItems(section, reason);
            endSection(section, "skipped");
        }
    }

    async function executeTool(section, item) {
        const module = item.module;
        const tool = tools[module.type];
        const controller = new AbortController();

        state.activeController = controller;
        item.status = "running";
        stats.startedToolCalls++;

        outputProcessor.setToolOwner(item.id);
        outputProcessor.setContentLanguage(getOutputLanguage(module));

        event("tool-start", {
            toolId: item.id,
            sectionId: section.id,
            title: module.type
        });

        let error = null;
        let exitCode;
        let streamedOutput = false;
        let locallyTerminated = false;

        item.testResultCapture = createTestResultCapture();

        function resumeToolDeadline() {
            if (section.clock.resume()) {
                scheduleDeadline(section);
            }
        }

        function checkpoint() {
            checkDeadline(section);

            if (state.stopped) {
                throw new Error("Execution stopped.");
            }

            if (section.timedOut) {
                throw new Error("Section deadline exceeded.");
            }

            controller.signal.throwIfAborted();
        }

        try {
            if (!state.stopped && !checkDeadline(section)) {
                const rootCapabilities = {};

                if (module.type === "copy-file" && typeof onFileRegistered !== "function") {
                    throw new Error("File registration is unavailable in this execution environment.");
                }

                if (module.type === "switch-root" && typeof rootAuthorization?.resolveSwitch === "function") {
                    rootCapabilities.resolveRootSwitch = value => rootAuthorization.resolveSwitch(value);
                }

                if (module.type === "allowed-roots" && typeof rootAuthorization?.list === "function") {
                    rootCapabilities.listAllowedRoots = () => rootAuthorization.list();
                }

                const rawResult = await tool.run(getToolArguments(module), {
                    cwd: rootFolder,
                    ...rootCapabilities,
                    signal: controller.signal,
                    sectionSettings: section.settings,
                    get deadline() { return section.clock.deadline; },
                    remainingTime: () => remainingTime(section),
                    checkpoint,
                    validCodeBlock: module.validCodeBlock,
                    nativeInteraction: nativeInteraction === true && (module.type === "pwsh" || module.type === "exec"),
                    onInputReady: typeof onInputReady === "function" && (module.type === "pwsh" || module.type === "exec")
                        ? capability => {
                            function isCurrent() {
                                return activeRun === state &&
                                    !state.stopped &&
                                    !locallyTerminated &&
                                    item.status === "running" &&
                                    state.activeController === controller &&
                                    !controller.signal.aborted &&
                                    !checkDeadline(section);
                            }

                            function invoke(operation) {
                                if (!isCurrent()) {
                                    return Promise.resolve({
                                        ok: false,
                                        error: "This Agent process is no longer accepting input."
                                    });
                                }

                                return operation();
                            }

                            if (!isCurrent()) return;

                            const inputCapability = Object.freeze({
                                send: (value, echo = false) => invoke(() => capability.send(value, echo === true)),
                                end: () => invoke(() => {
                                    resumeToolDeadline();
                                    return capability.end();
                                }),
                                getDeadlineState: () => section.clock.snapshot(),
                                pauseDeadline: () => {
                                    if (!isCurrent()) {
                                        return { ok: false, error: "This Agent process is no longer active." };
                                    }

                                    if (!section.clock.pause()) {
                                        return { ok: false, error: "Section timeout cannot be paused." };
                                    }

                                    scheduleDeadline(section);

                                    return { ok: true, deadline: section.clock.snapshot() };
                                },
                                resumeDeadline: () => {
                                    if (!isCurrent()) {
                                        return { ok: false, error: "This Agent process is no longer active." };
                                    }

                                    if (!section.clock.resume()) {
                                        return { ok: false, error: "Section timeout is not paused." };
                                    }

                                    scheduleDeadline(section);

                                    return { ok: true, deadline: section.clock.snapshot() };
                                },
                                ...(typeof capability.terminate === "function" ? {
                                    terminate: () => {
                                        if (!isCurrent()) {
                                            return {
                                                ok: false,
                                                error: "This Agent process is no longer active."
                                            };
                                        }

                                        // The process capability accepts termination
                                        // synchronously. Settlement remains part of
                                        // the original awaited tool execution.
                                        const result = capability.terminate();

                                        if (result?.ok === true) {
                                            locallyTerminated = true;
                                            resumeToolDeadline();
                                        }

                                        return result;
                                    }
                                } : {})
                            });

                            const identity = Object.freeze({
                                sectionId: section.id,
                                toolId: item.id,
                                toolName: module.type,
                                cwd: rootFolder
                            });

                            return onInputReady(inputCapability, identity);
                        }
                        : undefined,
                    onTestOutput: (value, source) => {
                        item.testResultCapture?.push(value, source);
                    },
                    onOutput: (value, metadata) => {
                        if (activeRun !== state || item.status !== "running") return;

                        if (state.stopped || checkDeadline(section)) {
                            // Continue suppressing ordinary cancelled tool
                            // output, but retain cancellation failure warnings.
                            if (metadata?.processLifecycleWarning === true) {
                                emit(value, true, metadata);
                            }

                            return;
                        }

                        if (String(value ?? "").length && !metadata?.event && metadata?.stream !== "diagnostic") {
                            streamedOutput = true;
                        }

                        emit(value, true, metadata);
                    }
                });

                stats.returnedToolCalls++;

                // Suspension belongs to the interactive tool, not to
                // subsequent tools in the same section.
                resumeToolDeadline();

                if (!state.stopped && !checkDeadline(section)) {
                    const result = validateToolResult(rawResult);

                    exitCode = result.exitCode;

                    if (streamedOutput && result.output?.length) {
                        throw new Error("Invalid tool result: a tool cannot both stream and return content output.");
                    }

                    if (module.type === "switch-root" && result.ok) {
                        if (typeof result.nextRoot !== "string" || !path.isAbsolute(result.nextRoot)) {
                            throw new Error("Invalid root transition: expected an authorized absolute directory.");
                        }

                        checkpoint();

                        const previousRoot = rootFolder;
                        rootFolder = result.nextRoot;

                        event("root-changed", {
                            sectionId: section.id,
                            toolId: item.id,
                            previousRoot,
                            root: rootFolder
                        });
                    }

                    if (module.type === "copy-file" && result.ok) {
                        if (!result.fileReference || typeof result.fileReference !== "object") {
                            throw new Error("Invalid file registration result.");
                        }

                        checkpoint();

                        // Registration is an internal execution capability,
                        // not a textual output event subject to output budgets.
                        onFileRegistered(result.fileReference);
                    }

                    if (result.output !== undefined) {
                        const prefixChars = result.structuralPrefixChars ?? 0;
                        const contentEnd = result.output.length - (result.structuralSuffixChars ?? 0);

                        if (prefixChars) emitStructural(result.output.slice(0, prefixChars));

                        if (contentEnd > prefixChars) {
                            emit(result.output.slice(prefixChars, contentEnd));
                        }

                        if (contentEnd < result.output.length) {
                            emitStructural(result.output.slice(contentEnd));
                        }
                    }

                    if (!result.ok) {
                        error = result.error;

                        if (!result.output && !locallyTerminated) {
                            emitStructural(`[Tool error] ${error}\r\n`);
                        }
                    }
                }
            }
        } catch (failure) {
            if (!state.stopped && !checkDeadline(section)) {
                error = failure?.message || String(failure) || "Tool failed.";
                emitStructural(`[Tool error] ${error}\r\n`);
            }
        } finally {
            resumeToolDeadline();
            state.activeController = null;
        }

        if (state.stopped) {
            endTool(section, item, "interrupted", "Execution stopped.");
            return "interrupted";
        }

        if (checkDeadline(section)) {
            endTool(section, item, "interrupted", "Section deadline exceeded.", exitCode);
            return "interrupted";
        }

        if (locallyTerminated) {
            const reason = "Interactive tool terminated by user.";

            emitStructural(`[Tool interrupted] ${reason}\r\n`);
            endTool(section, item, "interrupted", reason, exitCode);

            event("section-failed", {
                sectionId: section.id,
                error: reason
            });

            return "terminated";
        }

        if (error) {
            endTool(section, item, "failed", error, exitCode);

            event("section-failed", {
                sectionId: section.id,
                error
            });

            return "failed";
        }

        endTool(section, item, "done", null, exitCode);
        return "done";
    }

    async function finish(code, signal, error = null) {
        if (state.finished) return;
        state.finished = true;

        outputProcessor.flush();

        if (error) {
            emitStructural(`\r\n[Agent error] ${error.message ?? String(error)}\r\n`);
        }

        let gitTracking = null;

        try {
            gitTracking = await getGitTracking?.();
        } catch (trackingError) {
            gitTracking = {
                summary: `Git tracking unavailable: ${trackingError.message ?? String(trackingError)}`
            };
        }

        const finishedAt = Date.now();
        const duration = ((finishedAt - startedAt) / 1000).toFixed(2);

        const footerLines = [
            "",
            "========== RUN SUFFIX ==========",
            `Exit code: ${code ?? "n/a"}`,
            `Signal: ${signal ?? "none"}`,
            `Duration: ${duration} seconds`,
            `Tool calls requested: ${stats.requestedToolCalls}`,
            `Tool calls started: ${stats.startedToolCalls}`,
            `Tool calls returned: ${stats.returnedToolCalls}`,
            `Tool execution failures (thrown/structured): ${stats.failedToolCalls}`,
            `Tool calls skipped: ${stats.skippedToolCalls}`,
            `Tool calls interrupted: ${stats.interruptedToolCalls}`,
            `Sections timed out: ${stats.timedOutSections}`,
            `Unknown content blocks: ${stats.unknownBlocks}`,
            `Run output: ${stats.outputChars.toLocaleString()} characters`
        ];

        // Record generated footer coordinates while constructing the
        // text. Do not recover them by searching the completed output.
        const navigationMarkers = [];
        let footerOffset = footerLines.join("\r\n").length + 2;

        for (const { sectionId, stats: output } of suppressedSummaries) {
            const line = `Limited output (${sectionId}): O=${output.omittedChars} L=${output.truncatedLines} C=${output.truncatedChars} M=${output.compactLines}`;

            navigationMarkers.push({
                sectionId, kind: "omission-footer",
                start: footerOffset, end: footerOffset + line.length + 2
            });

            footerLines.push(line);
            footerOffset += line.length + 2;
        }

        footerLines.push(
            ...(gitTracking?.summary ? [gitTracking.summary] : []),
            `Finished: ${new Date(finishedAt).toLocaleString()}`,
            "========== END RUN ==========",
            ""
        );

        emit(footerLines.join("\r\n"), false, {
            stream: "ui", navigationMarkers
        });

        if (activeRun === state) activeRun = null;

        onExit({ code, signal });
    }

    activeRun = state;

    emit([
        "========== RUN PREFIX ==========",
        `app-version: ${appVersion}`,
        `app-process-started: ${appStartedAt}`,
        ...(powerShellVersion ? [`powershell-version: ${powerShellVersion}`] : []),
        ...(nativeInteraction ? ["execution-transport: native-interactive"] : []),
        `Root folder: ${rootFolder}`,
        `Available tools: ${availableTools.join(", ") || "(none)"}`,
        "Available directives: section",
        `Tool calls requested: ${stats.requestedToolCalls}`,
        `Started: ${new Date(startedAt).toLocaleString()}`,
        "========== RUN OUTPUT ==========",
        ""
    ].join("\r\n"), false);

    void (async () => {
        try {
            // Observe the accepted run before any tool can modify HEAD.
            // Initial tracking occurs outside cumulative section deadlines.
            if (prepareGitTracking) await prepareGitTracking();

            let stopAfterSection = false;
            let stoppedByTimeout = false;
            let stoppedByRootGuard = false;

            for (const section of plan.sections) {
                if (state.stopped || stopAfterSection) break;

                startSection(section);

                let failed = false;

                for (const item of section.items) {
                    if (state.stopped || checkDeadline(section)) break;

                    if (!item.id) {
                        stats.unknownBlocks++;
                        emit(toolCall("unknown") + ensureNewline(String(item.module.value)));
                        outputProcessor.flush();
                        item.status = "done";
                    } else {
                        const status = await executeTool(section, item);

                        if (status === "done" && item.module.type === "switch-root" && prepareGitTracking) {
                            // The root transition event has already queued
                            // the new repository observation. Finish it
                            // before another operation can modify that repo.
                            await prepareGitTracking();
                        }

                        const rootGuard = ROOT_GUARDS.has(item.module.type);

                        if (status === "interrupted") {
                            if (rootGuard && !state.stopped) {
                                stoppedByRootGuard = true;
                                stopAfterSection = true;
                            }

                            break;
                        }

                        if (status === "failed" || status === "terminated") {
                            failed = true;

                            if (rootGuard || section.settings.error !== "continue-next-tool") {
                                const policy = rootGuard ? "stop" : section.settings.error;

                                if (rootGuard) stoppedByRootGuard = true;

                                const message = rootGuard
                                    ? "[Error policy] stop: root guard failed; skipping all remaining operations.\r\n"
                                    : `[Error policy] ${policy}: skipping remaining operations.\r\n`;

                                emit(message, true, {
                                    stream: "agent", kind: "structural", navigationRole: "skip-policy"
                                });

                                skipPendingItems(section, rootGuard
                                    ? "Skipped after failed root guard."
                                    : `Skipped by error=${policy}.`);

                                stopAfterSection = policy === "stop";

                                break;
                            }
                        }
                    }

                    await yieldExecution();
                }

                if (state.stopped) {
                    skipPendingItems(section, "Execution stopped.");
                    endSection(section, "interrupted");
                    break;
                }

                if (checkDeadline(section)) {
                    const reason = `Section deadline exceeded (${section.settings.timeout} ms).`;

                    emitStructural(`[Section timeout] ${reason}\r\n`);

                    event("section-failed", {
                        sectionId: section.id,
                        error: reason
                    });

                    skipPendingItems(section, reason);
                    endSection(section, "interrupted");

                    if (section.settings.error === "stop" || stoppedByRootGuard) {
                        stopAfterSection = true;
                        stoppedByTimeout = true;
                    }
                } else {
                    endSection(section, failed ? "failed" : "done");
                }

                if (!stopAfterSection) await yieldExecution();
            }

            if (state.stopped) {
                skipPendingSections("Execution stopped.");
                await finish(null, "stopped");
            } else {
                if (stopAfterSection) {
                    skipPendingSections(stoppedByRootGuard
                        ? "Skipped after failed or interrupted root guard."
                        : stoppedByTimeout
                            ? "Skipped after section timeout with error=stop."
                            : "Skipped by error=stop.");
                }

                if (stoppedByTimeout) {
                    await finish(null, "timeout");
                } else {
                    await finish(
                        stats.failedToolCalls > 0 ||
                        stats.interruptedToolCalls > 0 ||
                        stats.timedOutSections > 0 ? 1 : 0,
                        null
                    );
                }
            }
        } catch (error) {
            const section = state.activeSection;

            if (section) {
                for (const item of section.items) {
                    if (item.id && item.status === "running") {
                        endTool(section, item, state.stopped ? "interrupted" : "failed", error.message);
                    }
                }

                skipPendingItems(section, "Execution aborted.");
                endSection(section, state.stopped ? "interrupted" : "failed");
            }

            skipPendingSections("Execution aborted.");

            await finish(state.stopped ? null : 1, state.stopped ? "stopped" : null, error);
        }
    })();

    return { ok: true };
}

function stop() {
    if (!activeRun) return { ok: false, error: "No agent process is running." };

    const state = activeRun;

    if (state.stopped) return { ok: true };

    state.stopped = true;
    state.activeController?.abort();

    // The execution lock remains held until the active tool settles.
    return { ok: true };
}

module.exports = { run, stop };