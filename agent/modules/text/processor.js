const path = require("node:path");
const os = require("node:os");
const { validateToolResult } = require("../../tools/tool-result");

let activeRun = null;

function run({ input, cwd, tools, appVersion = "unknown", appStartedAt = "unknown", onOutput, onExit }) {
    if (activeRun) return { ok: false, error: "An agent process is already running." };
    if (!Array.isArray(input)) return { ok: false, error: "Invalid Agent module list." };

    for (const module of input) {
        if (module?.type !== "section") continue;

        const unsupported = Object.keys(module.args || {}).filter(key => key !== "title");

        if (unsupported.length) {
            return { ok: false, error: `Unsupported section argument: ${unsupported.join(", ")}` };
        }

        if (module.args?.title !== undefined && typeof module.args.title !== "string") {
            return { ok: false, error: "Section title must be text." };
        }
    }

    const startedAt = Date.now();
    const rootFolder = path.resolve(cwd?.trim() || os.homedir());
    const availableTools = Object.keys(tools);

    const stats = {
        requestedToolCalls: input.filter(module => module && module.type !== "text" && module.type !== "unknown" && Object.hasOwn(tools, module.type)).length,
        startedToolCalls: 0,
        returnedToolCalls: 0,
        failedToolCalls: 0,
        unknownBlocks: 0,
        outputChars: 0
    };

    const state = { stopped: false, onExit, activeController: null, finished: false, sectionCount: 0, activeSectionId: null, activeSectionFailed: false, toolCount: 0, activeToolId: null };

    function emit(value, countAsOutput = true, metadata = { stream: "agent" }) {
        const text = String(value ?? "");
        if (!text && !metadata?.event) return;

        if (text && countAsOutput && metadata?.stream !== "diagnostic") stats.outputChars += text.length;
        onOutput(text, metadata);
    }

    function closeSection(status) {
        if (!state.activeSectionId) return;

        emit("", false, { stream: "ui", event: "section-end", sectionId: state.activeSectionId, status });
        state.activeSectionId = null;
        state.activeSectionFailed = false;
    }

    function finish(code, signal, error = null) {
        if (state.finished) return;
        if (state.activeToolId) {
            emit("", false, { stream: "ui", event: "tool-end", toolId: state.activeToolId, status: signal === "stopped" ? "interrupted" : "failed", error: error?.message });
            state.activeToolId = null;
        }
        if (state.activeSectionId) closeSection(signal === "stopped" ? "interrupted" : error || state.activeSectionFailed ? "failed" : "done");
        state.finished = true;

        if (error) {
            stats.failedToolCalls++;
            emit(`\r\n[Agent error] ${error.message ?? String(error)}\r\n`);
        }

        const finishedAt = Date.now();
        const duration = ((finishedAt - startedAt) / 1000).toFixed(2);

        emit([
            "",
            "========== RUN SUFFIX ==========",
            `Exit code: ${code ?? "n/a"}`,
            `Signal: ${signal ?? "none"}`,
            `Duration: ${duration} seconds`,
            `Tool calls requested: ${stats.requestedToolCalls}`,
            `Tool calls started: ${stats.startedToolCalls}`,
            `Tool calls returned: ${stats.returnedToolCalls}`,
            `Tool execution failures (thrown/structured): ${stats.failedToolCalls}`,
            `Unknown content blocks: ${stats.unknownBlocks}`,
            `Run output: ${stats.outputChars.toLocaleString()} characters`,
            `Finished: ${new Date(finishedAt).toLocaleString()}`,
            "========== END RUN ==========",
            ""
        ].join("\r\n"), false, { stream: "ui" });

        if (activeRun === state) activeRun = null;
        state.onExit({ code, signal });
    }

    activeRun = state;

    emit([
        "========== RUN PREFIX ==========",
        `app-version: ${appVersion}`,
        `app-process-started: ${appStartedAt}`,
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
            for (const module of input) {
                if (activeRun !== state || state.stopped) return;
                if (!module || module.type === "text") continue;

                if (module.type === "section") {
                    closeSection(state.activeSectionFailed ? "failed" : "done");

                    state.activeSectionId = `agent-section-${++state.sectionCount}`;
                    state.activeSectionFailed = false;

                    emit("", false, {
                        stream: "ui",
                        event: "section-start",
                        sectionId: state.activeSectionId,
                        title: String(module.args?.title ?? "").trim()
                    });

                    await new Promise(resolve => setTimeout(resolve, 1));
                    continue;
                }

                if (module.type === "unknown") {
                    const value = String(module.value ?? "");

                    if (!value.trim()) continue;

                    stats.unknownBlocks++;

                    const { toolCall, ensureNewline } = require("../../tools/file-utils");
                    emit(toolCall("unknown") + ensureNewline(value));
                } else {
                    const tool = tools[module.type];

                    if (!tool) throw new Error(`Unknown tool: ${module.type}`);

                    stats.startedToolCalls++;

                    let args;

                    switch (module.type) {
                        case "write":
                            args = { ...module.args, content: module.value };
                            break;
                        case "replace":
                            args = { ...module.args, oldContent: module.oldContent, newContent: module.newContent };
                            break;
                        case "overwrite-lines":
                            args = { ...module.args, content: module.value, expectedContent: module.expectedContent };
                            break;
                        case "pwsh":
                            args = { script: module.value };
                            break;

                        case "read":
                        case "delete":
                        case "tree":
                        case "search":
                            args = module.args;
                            break;
                        case "git":
                            args = module.value;
                            break;
                        default:
                            args = module.value;
                            break;
                    }

                    state.activeToolId = `agent-tool-${++state.toolCount}`;
                    emit("", false, { stream: "ui", event: "tool-start", toolId: state.activeToolId, sectionId: state.activeSectionId, title: module.type });

                    if (state.stopped) return;

                    const controller = new AbortController();

                    state.activeController = controller;

                    let error = null;
                    let exitCode;
                    let streamedOutput = false;

                    try {
                        const rawResult = await tool.run(args, {
                            cwd: rootFolder,
                            signal: controller.signal,
                            validCodeBlock: module.validCodeBlock,
                            onOutput: (value, metadata) => {
                                if (activeRun !== state || state.stopped) return;

                                if (String(value ?? "").length && !metadata?.event && metadata?.stream !== "diagnostic") {
                                    streamedOutput = true;
                                }

                                emit(value, true, metadata);
                            }
                        });

                        stats.returnedToolCalls++;

                        if (activeRun !== state || state.stopped) return;

                        const result = validateToolResult(rawResult);

                        exitCode = result.exitCode;

                        if (streamedOutput && result.output?.length) {
                            throw new Error("Invalid tool result: a tool cannot both stream and return content output.");
                        }

                        if (result.output !== undefined) emit(result.output);

                        if (!result.ok) {
                            error = result.error;

                            if (!result.output) emit(`[Tool error] ${error}\r\n`);
                        }
                    } catch (failure) {
                        if (activeRun !== state || state.stopped) return;

                        error = failure?.message || String(failure) || "Tool failed.";
                        emit(`[Tool error] ${error}\r\n`);
                    } finally {
                        state.activeController = null;
                    }
                    if (error) {
                        stats.failedToolCalls++;
                        if (state.activeSectionId) {
                            state.activeSectionFailed = true;
                            emit("", false, { stream: "ui", event: "section-failed", sectionId: state.activeSectionId, error });
                        }
                    }
                    if (state.activeToolId) {
                        emit("", false, { stream: "ui", event: "tool-end", toolId: state.activeToolId, status: error ? "failed" : "done", error, exitCode });
                        state.activeToolId = null;
                    }
                }

                await new Promise(resolve => setTimeout(resolve, 1));
            }

            if (activeRun !== state || state.stopped) return;

            finish(stats.failedToolCalls > 0 ? 1 : 0, null);
        } catch (error) {
            if (activeRun !== state || state.stopped) return;

            finish(1, null, error);
        } finally {
            // Do not release the execution lock while an interrupted tool
            // or external process is still settling.
            if (activeRun === state && state.stopped) {
                finish(null, "stopped");
            }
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

    // The execution loop finishes the run after the active tool settles.
    return { ok: true };
}

module.exports = { run, stop };