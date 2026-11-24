const path = require("node:path");
const os = require("node:os");

let activeRun = null;

function run({ input, cwd, tools, appVersion = "unknown", appStartedAt = "unknown", onOutput, onExit }) {
    if (activeRun) return { ok: false, error: "An agent process is already running." };
    if (!Array.isArray(input)) return { ok: false, error: "Invalid Agent module list." };

    const startedAt = Date.now();
    const rootFolder = path.resolve(cwd || os.homedir());
    const availableTools = Object.keys(tools);

    const stats = {
        requestedToolCalls: input.filter(module => module && module.type !== "text" && module.type !== "unknown" && Object.hasOwn(tools, module.type)).length,
        startedToolCalls: 0,
        returnedToolCalls: 0,
        failedToolCalls: 0,
        unknownBlocks: 0,
        outputChars: 0
    };

    const state = { stopped: false, onExit, activeTool: null, finished: false, finish: null, sectionCount: 0, activeSectionId: null, activeSectionFailed: false, toolCount: 0, activeToolId: null };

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

    state.finish = finish;
    activeRun = state;

    emit([
        "========== RUN PREFIX ==========",
        `app-version: ${appVersion}`,
        `app-process-started: ${appStartedAt}`,
        `Root folder: ${rootFolder}`,
        `Available tools: ${availableTools.join(", ") || "(none)"}`,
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

                if (module.type === "unknown") {
                    const value = String(module.value ?? "");

                    if (!value.trim()) continue;

                    stats.unknownBlocks++;

                    const { toolCall, ensureNewline } = require("../../tools/file-utils");
                    emit(toolCall("unknown") + ensureNewline(value));
                } else {
                    const tool = tools[module.type];

                    if (!tool) throw new Error(`Unknown tool: ${module.type}`);

                    state.activeTool = tool;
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
                            args = { ...module.args, content: module.value };
                            break;
                        case "pwsh":
                            args = { script: module.value };
                            break;
                        case "section":
                            closeSection(state.activeSectionFailed ? "failed" : "done");
                            state.activeSectionId = `agent-section-${++state.sectionCount}`;
                            state.activeSectionFailed = false;
                            args = { ...module.args, sectionId: state.activeSectionId };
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

                    if (module.type !== "section") {
                        state.activeToolId = `agent-tool-${++state.toolCount}`;
                        emit("", false, { stream: "ui", event: "tool-start", toolId: state.activeToolId, sectionId: state.activeSectionId, title: module.type });
                    }

                    let result;
                    let error = null;
                    try {
                        result = await tool.run(args, {
                            cwd,
                            validCodeBlock: module.validCodeBlock,
                            onOutput: (value, metadata) => {
                                if (activeRun === state && !state.stopped) emit(value, true, metadata);
                            }
                        });
                        if (activeRun !== state || state.stopped) return;
                        stats.returnedToolCalls++;
                        if (result && typeof result === "object" && Object.hasOwn(result, "ok")) {
                            if (result.output != null) emit(result.output);
                            if (!result.ok) {
                                error = result.error || "Tool failed";
                                if (result.output == null) emit(`[Tool error] ${error}\r\n`);
                            }
                        } else if (result != null) emit(String(result));
                    } catch (failure) {
                        if (activeRun !== state || state.stopped) return;
                        error = failure.message || String(failure);
                        emit(`[Tool error] ${error}\r\n`);
                    }

                    state.activeTool = null;
                    if (error) {
                        stats.failedToolCalls++;
                        if (state.activeSectionId) {
                            state.activeSectionFailed = true;
                            emit("", false, { stream: "ui", event: "section-failed", sectionId: state.activeSectionId, error });
                        }
                    }
                    if (state.activeToolId) {
                        emit("", false, { stream: "ui", event: "tool-end", toolId: state.activeToolId, status: error ? "failed" : "done", error });
                        state.activeToolId = null;
                    }
                }

                await new Promise(resolve => setTimeout(resolve, 1));
            }

            if (activeRun !== state) return;

            finish(stats.failedToolCalls > 0 ? 1 : 0, null);
        } catch (error) {
            if (activeRun !== state) return;

            state.activeTool = null;
            finish(1, null, error);
        }
    })();

    return { ok: true };
}

function stop() {
    if (!activeRun) return { ok: false, error: "No agent process is running." };

    const state = activeRun;
    state.stopped = true;

    try {
        state.activeTool?.stop?.();
    } catch {}

    state.finish?.(null, "stopped");

    return { ok: true };
}

module.exports = { run, stop };