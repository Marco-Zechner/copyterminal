(() => {
    const $ = id => document.getElementById(id);

    const inputPrefix = $("inputPrefix");
    const shellInput = $("inputText");
    const agentRawInput = $("agentRawInput");
    const inputSuffix = $("inputSuffix");
    const beforeOutput = $("beforeOutput");
    const output = $("outputText");
    const afterOutput = $("afterOutput");
    const rootFolder = $("rootFolder");
    const runButton = $("runButton");
    const stopButton = $("stopButton");
    const pasteButton = $("pasteButton");
    const copyButton = $("copyButton");
    const clearButton = $("clearButton");
    const browseButton = $("browseButton");
    const shellModeButton = $("shellMode");
    const agentModeButton = $("agentMode");
    const toolsInputModeButton = $("toolsInputMode");
    const rawInputModeButton = $("rawInputMode");
    const processedOutputModeButton = $("processedOutputMode");
    const rawOutputModeButton = $("rawOutputMode");
    const outputCount = $("outputCount");
    const status = $("status");
    const inputCenterTitle = $("inputCenterTitle");
    const outputCenterTitle = $("outputCenterTitle");
    const shellInputArea = $("shellInputArea");
    const agentRawInputArea = $("agentRawInputArea");
    const agentRenderedArea = $("agentRenderedArea");
    const inputPrefixBlock = $("inputPrefixBlock");
    const inputPrefixSplitter = $("inputPrefixSplitter");
    const inputSuffixBlock = $("inputSuffixBlock");
    const inputSuffixSplitter = $("inputSuffixSplitter");
    const menuModeHint = $("menuModeHint");

    const appInfoPromise = window.copyTerminal.getAppInfo().catch(() => ({ version: "unknown", startedAt: "unknown" }));

    const sourceEditors = new Set([
        inputPrefix, shellInput, agentRawInput, inputSuffix
    ]);

    document.querySelectorAll("textarea").forEach(textarea => {
        window.LineEditor.attach(textarea, {
            preserveSource: sourceEditors.has(textarea),
            managedHighlight: sourceEditors.has(textarea)
        });
    });

    const state = {
        mode: "shell",
        inputView: "raw",
        outputView: "processed",
        isRunning: false,
        stopRequested: false,
        runOutputSuffix: "",
        rawOutput: "",
        processedOutput: "",
        shellRun: null,
        viewBusy: false,
        preparing: false
    };

    function getInputEditors(mode = state.mode) {
        return {
            prefix: inputPrefix,
            raw: mode === "agent" ? agentRawInput : shellInput,
            suffix: inputSuffix
        };
    }

    const documentHighlight = window.DocumentHighlight.create({
        getMode: () => state.mode,
        getParts: getInputSource,
        getEditors: getInputEditors
    });

    for (const editor of sourceEditors) {
        editor.addEventListener("input", documentHighlight.refresh);
    }

    function setStatus(message, kind = "") {
        status.textContent = message;
        status.dataset.state = kind;
    }


    function reportAgentParseError(result, source, action) {
        const diagnostic = window.AgentDiagnostics.formatParseError(result, source, action);

        state.rawOutput = diagnostic;
        state.processedOutput = diagnostic;

        renderOutput();
        output.scrollTop = 0;
        output.scrollLeft = 0;
        ensureLineEditorRefresh(output);

        setStatus("Agent syntax error", "error");
    }

    function setRunning(running) {
        state.isRunning = running;
        runButton.disabled = running;
        stopButton.disabled = !running;
    }

    function ensureLineEditorRefresh(...nodes) {
        for (const node of nodes) {
            if (node) window.LineEditor.refresh(node);
        }
    }

    function getInputSource(mode = state.mode) {
        const editors = getInputEditors(mode);

        return Object.fromEntries(Object.entries(editors).map(
            ([key, editor]) => [key, window.LineEditor.getValue(editor)]
        ));
    }

    function combineParts(parts) {
        return window.HighlightProjection.projectSources(parts).source;
    }

    function getShellCombinedInput() { return combineParts(getInputSource("shell")); }
    function getAgentRawSource() { return combineParts(getInputSource("agent")); }

    function applySourceParts(parts, mode = state.mode) {
        const editors = getInputEditors(mode);

        for (const [key, editor] of Object.entries(editors)) {
            window.LineEditor.setValue(editor, parts[key] ?? "");
        }

        documentHighlight.refresh();
    }

    // Changes are applied to original source spans, never to a regenerated document.
    // Prefix/raw/suffix are independent editors: cross-editor changes must be made in Raw.
    function syncRenderedInput() {
        if (state.mode !== "agent" || state.inputView !== "tools") return;
        const changes = window.AgentUI.getChanges();
        if (!changes.length) return;
        applySourceParts(window.AgentSource.applyChanges(getInputSource("agent"), changes), "agent");
    }

    function updateOutputCount() {
        const value = output.value;
        const lines = value.length ? value.split(/\r\n|\r|\n/).length : 0;
        outputCount.textContent = `${value.length.toLocaleString()} chars · ${lines.toLocaleString()} lines`;
    }

    function renderOutput() {
        output.value = state.outputView === "raw" ? state.rawOutput : state.processedOutput;
        ensureLineEditorRefresh(output);
        updateOutputCount();
        output.scrollTop = output.scrollHeight;
        outputCenterTitle.textContent = state.outputView === "raw" ? "Raw output" : "Processed output";
    }

    function appendOutput(value, stream = "ui", processedValue = value) {
        const text = String(value ?? "");
        const processedText = String(processedValue ?? "");

        if (!text && !processedText) return;

        window.RunHistory.appendOutput(text, stream, processedText);

        if (stream === "diagnostic") return;

        state.rawOutput += text;
        state.processedOutput += processedText;

        const visibleAddition = state.outputView === "raw" ? text : processedText;

        if (!visibleAddition) return;

        output.value = state.outputView === "raw" ? state.rawOutput : state.processedOutput;
        ensureLineEditorRefresh(output);
        updateOutputCount();
        output.scrollTop = output.scrollHeight;
    }

    function setOutputView(view) {
        state.outputView = view;
        window.RunHistory.setOutputView(view);
        processedOutputModeButton.classList.toggle("selected", view === "processed");
        rawOutputModeButton.classList.toggle("selected", view === "raw");
        processedOutputModeButton.setAttribute("aria-pressed", String(view === "processed"));
        rawOutputModeButton.setAttribute("aria-pressed", String(view === "raw"));
        renderOutput();
    }

    function finishShellRun({ code, signal }) {
        if (!state.shellRun) return;

        const run = state.shellRun;
        state.shellRun = null;
        const finishedAt = Date.now();
        const duration = ((finishedAt - run.startedAt) / 1000).toFixed(2);

        appendOutput([
            "",
            "========== RUN SUFFIX ==========",
            `Exit code: ${code ?? "n/a"}`,
            `Signal: ${signal ?? "none"}`,
            `Duration: ${duration} seconds`,
            `Run output: ${run.outputChars.toLocaleString()} characters`,
            `Finished: ${new Date(finishedAt).toLocaleString()}`,
            "========== END RUN ==========",
            ""
        ].join("\r\n"));
    }

    function finishRunOutput() {
        if (state.runOutputSuffix) appendOutput(state.runOutputSuffix);
        state.runOutputSuffix = "";
    }

    function showInputView(view) {
        state.inputView = view;
        toolsInputModeButton.classList.toggle("selected", view === "tools");
        rawInputModeButton.classList.toggle("selected", view === "raw");
        toolsInputModeButton.setAttribute("aria-pressed", String(view === "tools"));
        rawInputModeButton.setAttribute("aria-pressed", String(view === "raw"));
        updateInputLayout();
    }

    async function setInputView(view) {
        if (state.mode !== "agent" || state.viewBusy || state.preparing || state.isRunning) return false;
        if (state.inputView === view) return true;
        state.viewBusy = true;
        try {
            if (view === "raw") {
                try { syncRenderedInput(); } catch (error) {
                    if (!window.confirm(`${error.message}\n\nDiscard unsaved rendered edits and return to Raw?`)) throw error;
                }
                showInputView("raw");
                return true;
            }
            const source = getAgentRawSource();
            const parsed = await window.copyTerminal.parseAgentInput(source);
            if (state.mode !== "agent" || source !== getAgentRawSource()) return false;
            if (!parsed.ok) {
                reportAgentParseError(parsed, source, "Tools");
                return false;
            }
            window.AgentUI.loadModules(parsed.modules);
            showInputView("tools");
            return true;
        } catch (error) {
            setStatus(error.message, "error");
            return false;
        } finally { state.viewBusy = false; }
    }

    function updateInputLayout() {
        const usingTools = state.mode === "agent" && state.inputView === "tools";
        const usingAgentRaw = state.mode === "agent" && state.inputView === "raw";

        shellInputArea.hidden = state.mode !== "shell";
        agentRawInputArea.hidden = !usingAgentRaw;
        agentRenderedArea.hidden = !usingTools;

        inputPrefixBlock.hidden = usingTools;
        inputPrefixSplitter.hidden = usingTools;
        inputSuffixBlock.hidden = usingTools;
        inputSuffixSplitter.hidden = usingTools;

        toolsInputModeButton.disabled = state.mode !== "agent";
        $("inputViewToggle").hidden = state.mode !== "agent";
        $("globalIgnorePanel").hidden = state.mode !== "agent";

        if (state.mode === "shell") {
            inputCenterTitle.textContent = "Raw input";
            menuModeHint.textContent = "Shell joins nonempty input regions with a newline when needed.";
        } else if (usingTools) {
            inputCenterTitle.textContent = "Rendered input";
            menuModeHint.textContent = "Agent Tools view runs the rendered module list.";
        } else {
            inputCenterTitle.textContent = "Raw input";
            menuModeHint.textContent = "Agent joins nonempty input regions with a newline when needed, preserving the original markers.";
        }

        menuModeHint.title = menuModeHint.textContent;

        ensureLineEditorRefresh(inputPrefix, shellInput, agentRawInput, inputSuffix);
        window.WorkspaceLayout.refresh();

        documentHighlight.refresh();
    }

    function setMode(newMode) {
        if (state.viewBusy || state.preparing || state.isRunning) return false;
        if (state.mode === "agent" && state.inputView === "tools" && newMode !== "agent") {
            try { syncRenderedInput(); } catch (error) { setStatus(error.message, "error"); return false; }
        }
        state.mode = newMode;
        shellModeButton.classList.toggle("selected", newMode === "shell");
        agentModeButton.classList.toggle("selected", newMode === "agent");
        shellModeButton.setAttribute("aria-pressed", String(newMode === "shell"));
        agentModeButton.setAttribute("aria-pressed", String(newMode === "agent"));

        if (newMode === "shell") {
            state.inputView = "raw";
        }

        showInputView(state.inputView);
        return true;
    }

    window.RunHistory.init(entry => {
        if (!setMode(entry.mode)) return;
        showInputView("raw");
        if (entry.inputSource) applySourceParts(entry.inputSource, entry.mode);
        else applySourceParts({ prefix: "", raw: String(entry.input ?? ""), suffix: "" }, entry.mode);
        state.rawOutput = entry.rawOutput ?? "";
        state.processedOutput = entry.processedOutput ?? "";
        setOutputView(entry.outputView ?? "processed");
        setStatus(`Loaded ${entry.mode} history`, "success");
    });

    window.copyTerminal.onOutput(value => {
        if (value?.event) {
            window.RunHistory.handleEvent(value);
            return;
        }

        const text = String(value?.text ?? "");
        const stream = value?.stream ?? "agent";

        // Shell output is currently untransformed. Agent output explicitly
        // supplies processedText, including empty processed-only/raw-only frames.
        const processedText = value?.processedText ?? text;

        if (state.shellRun && stream !== "diagnostic") {
            state.shellRun.outputChars += text.length;
        }

        appendOutput(text, stream, processedText);
    });

    window.copyTerminal.onExit(({ code, signal }) => {
        finishShellRun({ code, signal });
        finishRunOutput();
        window.RunHistory.finish({ code, signal: state.stopRequested ? "stopped" : signal });
        setRunning(false);

        if (state.stopRequested) {
            setStatus("Stopped");
        } else if (code === 0) {
            setStatus("Finished · exit 0", "success");
        } else {
            setStatus(`Finished · exit ${code ?? signal ?? "unknown"}`, "error");
        }

        state.stopRequested = false;
    });

    shellModeButton.addEventListener("click", () => setMode("shell"));
    agentModeButton.addEventListener("click", () => setMode("agent"));
    toolsInputModeButton.addEventListener("click", () => void setInputView("tools"));
    rawInputModeButton.addEventListener("click", () => void setInputView("raw"));
    processedOutputModeButton.addEventListener("click", () => setOutputView("processed"));
    rawOutputModeButton.addEventListener("click", () => setOutputView("raw"));

    browseButton.addEventListener("click", async () => {
        try {
            const folder = await window.copyTerminal.chooseRootFolder();
            if (folder) rootFolder.value = folder;
        } catch {
            setStatus("Folder selection failed", "error");
        }
    });

    pasteButton.addEventListener("click", async () => {
        if (state.viewBusy || state.preparing || state.isRunning) return;
        try {
            const text = await window.copyTerminal.readClipboard();

            if (!text) {
                setStatus("Clipboard is empty");
                return;
            }

            if (state.mode === "shell") {
                window.LineEditor.setValue(shellInput, text);
                documentHighlight.refresh();
                setStatus("Pasted", "success");
                return;
            }

            window.LineEditor.setValue(agentRawInput, text);
            window.AgentUI.clear();
            showInputView("raw");
            setStatus("Pasted into Agent raw input", "success");
        } catch (error) {
            setStatus(`Paste failed: ${error?.message ?? error}`, "error");
        }
    });

    runButton.addEventListener("click", async () => {
        if (state.isRunning || state.preparing || state.viewBusy) return;
        const cwd = rootFolder.value.trim();
        const mode = state.mode;
        let payload, historyInput, inputSource;
        state.preparing = true;
        runButton.disabled = true;
        try {
            if (mode === "agent") syncRenderedInput();
            inputSource = getInputSource(mode);
            const source = combineParts(inputSource);
            if (!source.trim()) { setStatus("Input is empty", "error"); return; }
            if (mode === "shell") payload = source;
            else {
                const parsed = await window.copyTerminal.parseAgentInput(source);
                if (!parsed.ok) {
                    showInputView("raw");
                    reportAgentParseError(parsed, source, "Run");
                    return;
                }
                if (source !== getAgentRawSource()) { showInputView("raw"); setStatus("Input changed during parsing; press Run again.", "error"); return; }
                payload = parsed.modules;
                if (state.inputView === "tools") window.AgentUI.loadModules(payload);
            }
            historyInput = payload;
        } catch (error) {
            setStatus(`Unable to prepare run: ${error.message}`, "error");
            return;
        } finally {
            state.preparing = false;
            runButton.disabled = false;
        }
        setRunning(true);

        state.rawOutput = "";
        state.processedOutput = "";
        renderOutput();
        window.RunHistory.start({ mode, input: historyInput, inputSource, outputView: state.outputView });

        const appInfo = await appInfoPromise;
        state.runOutputSuffix = afterOutput.value;
        appendOutput(beforeOutput.value);
        state.shellRun = null;

        if (state.mode === "shell") {
            const startedAt = Date.now();
            const workingDirectory = cwd || "(default home directory)";
            state.shellRun = { startedAt, outputChars: 0 };

            appendOutput([
                "========== RUN PREFIX ==========",
                "Mode: Shell",
                `app-version: ${appInfo.version}`,
                `app-process-started: ${appInfo.startedAt}`,
                `Working directory: ${workingDirectory}`,
                `Started: ${new Date(startedAt).toLocaleString()}`,
                "========== RUN OUTPUT ==========",
                ""
            ].join("\r\n"));
        }

        state.stopRequested = false;
        setRunning(true);
        setStatus("Running...", "running");

        try {
            const result = await window.copyTerminal.start(mode, payload, cwd);

            if (!result.ok) {
                appendOutput(`[Error] ${result.error}\r\n`);
                finishShellRun({ code: null, signal: "start-failed" });
                finishRunOutput();
                window.RunHistory.finish({ code: null, signal: "start-failed" });
                setRunning(false);
                setStatus("Ready", "error");
            }
        } catch (error) {
            appendOutput(`[Error] ${error.message}\r\n`);
            finishShellRun({ code: null, signal: "start-error" });
            finishRunOutput();
            window.RunHistory.finish({ code: null, signal: "start-error" });
            setRunning(false);
            setStatus("Failed", "error");
        }
    });

    stopButton.addEventListener("click", async () => {
        try {
            state.stopRequested = true;
            const result = await window.copyTerminal.stop();

            if (result.ok && state.isRunning) {
                setStatus("Stopping...", "running");
            } else {
                state.stopRequested = false;
                setStatus(result.error, "error");
            }
        } catch {
            state.stopRequested = false;
            setStatus("Stop failed", "error");
        }
    });

    copyButton.addEventListener("click", async () => {
        const text = state.outputView === "raw" ? state.rawOutput : state.processedOutput;

        if (!text) {
            setStatus("Output is empty");
            return;
        }

        try {
            await window.copyTerminal.copy(text);
            setStatus("Output copied", "success");
        } catch {
            setStatus("Copy failed", "error");
        }
    });

    clearButton.addEventListener("click", () => {
        if (state.viewBusy || state.preparing || state.isRunning) return;
        for (const editor of sourceEditors) {
            window.LineEditor.setValue(editor, "");
        }
        beforeOutput.value = "";
        afterOutput.value = "";
        state.rawOutput = "";
        state.processedOutput = "";
        window.AgentUI.clear();
        showInputView("raw");
        renderOutput();
        ensureLineEditorRefresh(inputPrefix, shellInput, agentRawInput, inputSuffix, beforeOutput, afterOutput, output);
        setStatus("Input and output cleared");
    });





    setMode("shell");
    setOutputView("processed");
    window.WorkspaceLayout.refresh();
})();
