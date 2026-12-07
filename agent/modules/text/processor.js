const { formatRuntimeMetadata } = require("../../../shell/runtime-metadata");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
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
const { MAX_RECORDS: MAX_REMINDER_RECORDS } = require("../../../extensions/reminder-engine");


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

        section.items.push({
            module, moduleIndex, id,
            ordinal: id ? requestedToolCalls : null,
            status: "pending"
        });
    }

    return { sections, requestedToolCalls };
}

function getToolArguments(module) {
    if (module.dynamicTool === true) {
        return {
            args: module.args,
            payload: module.payloadMode === "text" ? module.value : undefined
        };
    }

    switch (module.type) {
        case "write":
        case "patch":
            return { ...module.args, content: module.value };
        case "replace":
            return { ...module.args, oldContent: module.oldContent, newContent: module.newContent };
        case "overwrite-lines":
            return { ...module.args, content: module.value, expectedContent: module.expectedContent };
        case "pwsh":
        case "bash":
            return { script: module.value };
        case "read":
        case "delete":
        case "tree":
        case "search":
        case "rg":
        case "help":
        case "verify-root":
        case "switch-root":
        case "allowed-roots":
        case "copy-file":
        case "extensions":
            return module.args;
        default:
            return module.value;
    }
}

function yieldExecution() {
    return new Promise(resolve => setTimeout(resolve, 1));
}

function run({ input, cwd, tools, appVersion = "unknown", appStartedAt = "unknown", runtimeInfo, onOutput, onExit, getGitTracking, rootAuthorization, prepareGitTracking, onInputReady, onFileRegistered, nativeInteraction = false, evaluateReminders }) {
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
        activeTool: null,
        finished: false,
        runId: randomUUID(),
        startedMonotonic: performance.now(),
        sectionsStarted: 0,
        completedTools: 0,
        snapshot,
        requestSkip
    };

    // Availability is advisory for presentation. Every request is
    // independently validated against current scheduler state.
    function getSkipAvailability() {
        const section = state.activeSection;
        const tool = state.activeTool;
        const controller = state.activeController;

        if (state.stopped || state.finished || !section || !tool ||
            !controller || controller.signal.aborted ||
            !tool.acceptingSkip || tool.terminationRequested ||
            tool.skipRequested || section.timedOut ||
            remainingTime(section) <= 0 ||
            ROOT_GUARDS.has(tool.name)) {
            return { tool: false, section: false };
        }

        // Skipping a section must never bypass an unexecuted root guard.
        const pendingRootGuard = section.items.some(item =>
            item.status === "pending" && ROOT_GUARDS.has(item.module.type));

        return { tool: true, section: !pendingRootGuard };
    }

    function requestSkip(request) {
        const reject = error => ({ ok: false, error });

        if (!request || typeof request !== "object" || Array.isArray(request) ||
            !["tool", "section"].includes(request.action)) {
            return reject("Invalid skip request.");
        }

        const section = state.activeSection;
        const tool = state.activeTool;
        const controller = state.activeController;

        if (activeRun !== state || state.finished || state.stopped ||
            !section || !tool || !controller ||
            request.runId !== state.runId ||
            request.sectionId !== section.id ||
            request.toolId !== tool.id) {
            return reject("This Agent operation is no longer active.");
        }

        if (ROOT_GUARDS.has(tool.name)) {
            return reject("Root guards cannot be skipped.");
        }

        if (request.action === "section" && section.items.some(item =>
            item.status === "pending" && ROOT_GUARDS.has(item.module.type))) {
            return reject("This section contains an unexecuted root guard.");
        }

        if (checkDeadline(section) || !getSkipAvailability()[request.action]) {
            return reject("This Agent operation cannot be skipped now.");
        }

        const reason = request.action === "section"
            ? "Section skipped by user." : "Tool skipped by user.";

        // Record intent before aborting: abort listeners may run
        // synchronously and can trigger additional lifecycle callbacks.
        tool.skipRequested = request.action;
        tool.acceptingSkip = false;

        // A paused interactive deadline belongs to the current tool.
        // Cancellation must not pass its suspension to later operations.
        if (section.clock.resume()) scheduleDeadline(section);

        controller.abort(new Error(reason));

        // The normal scheduler remains responsible for settlement,
        // accounting, and deciding which operation runs next.
        return { ok: true };
    }

    // Return detached values only. Reading telemetry must not trigger
    // cancellation, execute tools, or alter output accounting.
    function snapshot() {
        const now = performance.now();
        const section = state.activeSection;
        const tool = state.activeTool;
        const deadline = section?.clock.snapshot();

        const phase = state.finished ? "finishing"
            : state.stopped ? "stopping"
            : tool && (state.activeController?.signal.aborted || tool.terminationRequested) ? "cancelling"
            : tool ? "running"
            : section ? "between-tools"
            : state.sectionsStarted ? "between-sections"
            : "preparing";

        const settledTools = state.completedTools + stats.failedToolCalls +
            stats.interruptedToolCalls + stats.skippedToolCalls;

        return {
            runId: state.runId,
            mode: "agent",
            phase,
            elapsedMs: Math.max(0, now - state.startedMonotonic),
            nativeInteraction: nativeInteraction === true,
            skip: getSkipAvailability(),
            counts: {
                requested: stats.requestedToolCalls,
                started: stats.startedToolCalls,
                returned: stats.returnedToolCalls,
                completed: state.completedTools,
                failed: stats.failedToolCalls,
                interrupted: stats.interruptedToolCalls,
                skipped: stats.skippedToolCalls,
                settled: settledTools,
                timedOutSections: stats.timedOutSections
            },
            section: section ? {
                id: section.id,
                title: section.settings.title,
                implicit: section.implicit,
                errorPolicy: section.settings.error,
                timedOut: section.timedOut,
                deadline: deadline ? {
                    finite: deadline.finite,
                    paused: deadline.paused,
                    remainingMs: deadline.finite ? deadline.remainingMs : null,
                    pauseRemainingMs: deadline.pauseRemainingMs
                } : null
            } : null,
            tool: tool ? {
                id: tool.id,
                name: tool.name,
                ordinal: tool.ordinal,
                preview: tool.preview,
                elapsedMs: Math.max(0, now - tool.startedAt),
                hasOutput: tool.lastOutputAt !== null,
                silenceMs: Math.max(0, now - (tool.lastOutputAt ?? tool.startedAt)),
                terminationRequested: tool.terminationRequested,
                skipRequested: tool.skipRequested
            } : null
        };
    }

    function recordToolOutput(item) {
        if (state.activeTool?.id === item.id && item.status === "running") {
            state.activeTool.lastOutputAt = performance.now();
        }
    }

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
        state.sectionsStarted++;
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

        if (state.activeTool?.id === item.id) state.activeTool = null;

        if (status === "done") state.completedTools++;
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

        const preview = module.type === "exec" ? String(module.value ?? "")
            : module.type === "rg" ? String(module.args?.pattern ?? "")
            : "";

        const activeTool = state.activeTool = {
            id: item.id,
            name: module.type,
            ordinal: item.ordinal,
            preview: preview.length > 160 ? preview.slice(0, 160) + "…" : preview,
            startedAt: performance.now(),
            lastOutputAt: null,
            terminationRequested: false,
            acceptingSkip: true,
            skipRequested: null
        };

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
            if (!state.stopped && !checkDeadline(section) && !activeTool.skipRequested) {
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
                    nativeInteraction: nativeInteraction === true && ["pwsh", "bash", "exec"].includes(module.type),
                    onInputReady: typeof onInputReady === "function" && ["pwsh", "bash", "exec"].includes(module.type)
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
                                            state.activeTool.terminationRequested = true;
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

                        if (state.stopped || checkDeadline(section) || activeTool.skipRequested) {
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

                        // Track original activity before compression, output
                        // budgets, buffering and renderer repaint scheduling.
                        if (String(value ?? "").length &&
                            !metadata?.event &&
                            metadata?.stream !== "diagnostic" &&
                            metadata?.stream !== "ui" &&
                            metadata?.kind !== "structural" &&
                            metadata?.inputSubmission !== true &&
                            metadata?.processLifecycleWarning !== true) {
                            recordToolOutput(item);
                        }

                        emit(value, true, metadata);
                    }
                });

                stats.returnedToolCalls++;
                activeTool.acceptingSkip = false;

                // Suspension belongs to the interactive tool, not to
                // subsequent tools in the same section.
                resumeToolDeadline();

                if (!state.stopped && !checkDeadline(section) && !activeTool.skipRequested) {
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
                            recordToolOutput(item);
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
            activeTool.acceptingSkip = false;

            if (!state.stopped && !checkDeadline(section) && !activeTool.skipRequested) {
                error = failure?.message || String(failure) || "Tool failed.";
                emitStructural(`[Tool error] ${error}\r\n`);
            }
        } finally {
            activeTool.acceptingSkip = false;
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

        if (activeTool.skipRequested) {
            const action = activeTool.skipRequested;
            const reason = action === "section"
                ? "Section skipped by user." : "Tool skipped by user.";

            emitStructural(`[Tool interrupted] ${reason}\r\n`);
            endTool(section, item, "interrupted", reason);

            event("section-failed", {
                sectionId: section.id,
                error: reason
            });

            return action === "section" ? "skip-section" : "skip-tool";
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

    async function collectReminders() {
        if (typeof evaluateReminders !== "function" || state.stopped) return undefined;

        const controller = new AbortController();
        state.activeController = controller;

        try {
            const records = [];

            // Retain at most one extra record so the evaluator can
            // distinguish a complete observation from a limited one.
            collect: for (const section of plan.sections) {
                for (const item of section.items) {
                    if (!item.id) continue;
                    records.push({ ordinal: item.ordinal, status: item.status, module: item.module });
                    if (records.length > MAX_REMINDER_RECORDS) break collect;
                }
            }

            const result = await evaluateReminders(records, { signal: controller.signal });

            if (!state.stopped && !controller.signal.aborted && result?.entries?.length) {
                return result;
            }
        } catch {
            // Advisory evaluation must never replace a settled execution
            // result or emit a tool failure into the original transcript.
        } finally {
            if (state.activeController === controller) state.activeController = null;
        }

        return undefined;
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

        const reminderReport = signal || state.stopped ? undefined : await collectReminders();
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

        onExit({ code, signal, ...(reminderReport ? { reminderReport } : {}) });
    }

    activeRun = state;

    emit([
        "========== RUN PREFIX ==========",
        `app-version: ${appVersion}`,
        `app-process-started: ${appStartedAt}`,
        ...(runtimeInfo ? formatRuntimeMetadata(runtimeInfo) : []),
        ...(nativeInteraction ? ["execution-transport: native-interactive"] : []),
        `Root folder: ${rootFolder}`,
        `Available tools: ${availableTools.join(", ") || "(none)"}`,
        ...(runtimeInfo?.unavailableScriptTool ? [`Platform-unavailable tools: ${runtimeInfo.unavailableScriptTool}`] : []),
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
                let manuallySkippedSection = false;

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

                        if (status === "skip-tool" || status === "skip-section") {
                            failed = true;

                            if (status === "skip-section") {
                                manuallySkippedSection = true;

                                emit("[User skip] Skipping remaining operations in this section.\r\n", true, {
                                    stream: "agent", kind: "structural", navigationRole: "skip-policy"
                                });

                                skipPendingItems(section, "Section skipped by user.");

                                break;
                            }

                            // An explicit Skip tool overrides the ordinary
                            // section error policy, but not Stop or timeout.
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
                    endSection(section, manuallySkippedSection
                        ? "interrupted" : failed ? "failed" : "done");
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

function getExecutionSnapshot() {
    return activeRun?.snapshot() ?? null;
}

function requestSkip(request) {
    if (!activeRun) return { ok: false, error: "No agent process is running." };

    return activeRun.requestSkip(request);
}

module.exports = { run, stop, getExecutionSnapshot, requestSkip };