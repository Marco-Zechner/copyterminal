(() => {
    const $ = id => document.getElementById(id);

    const inputPrefix = $("inputPrefix");
    const shellInput = $("inputText");
    const agentRawInput = $("agentRawInput");
    const hotfixInput = $("hotfixInput");
    const hotfixInputArea = $("hotfixInputArea");
    const hotfixModeButton = $("hotfixMode");
    const inputSuffix = $("inputSuffix");
    const beforeOutput = $("beforeOutput");
    const output = $("outputText");
    const afterOutput = $("afterOutput");
    const rootFolder = $("rootFolder");
    const runButton = $("runButton");
    const stopButton = $("stopButton");
    const pasteButton = $("pasteButton");
    const copyButton = $("copyButton");
    const copyFileButton = $("copyFileButton");
    const showFileButton = $("showFileButton");
    let fileOperation = null;
    let workspaceFindPanel = null;
    const clearButton = $("clearButton");
    const browseButton = $("browseButton");
    const nativeProfile = window.RuntimeMetadata.describePlatform(window.copyTerminal.platform);
    const shellModeButton = $("shellMode");
    shellModeButton.textContent = nativeProfile.workspaceLabel;

    if (nativeProfile.name === "bash") {
        $("inputText").placeholder = "Enter Bash commands...";
        document.querySelector(".interactive-run-option").title =
            "Auto keeps stdin open and streams native prompts. Non-interactive closes stdin immediately. Both use native Bash exit semantics.";
    }
    const agentModeButton = $("agentMode");
    const toolsInputModeButton = $("toolsInputMode");
    const gridInputModeButton = $("gridInputMode");
    const rawInputModeButton = $("rawInputMode");
    const processedOutputModeButton = $("processedOutputMode");
    const rawOutputModeButton = $("rawOutputMode");
    const outputCount = $("outputCount");
    const status = $("status");
    const inputCenterTitle = $("inputCenterLabel");
    const outputCenterTitle = $("outputCenterTitle");
    const shellInputArea = $("shellInputArea");
    const agentRawInputArea = $("agentRawInputArea");
    const agentRenderedArea = $("agentRenderedArea");
    const inputPrefixBlock = $("inputPrefixBlock");
    const inputPrefixSplitter = $("inputPrefixSplitter");
    const inputSuffixBlock = $("inputSuffixBlock");
    const inputSuffixSplitter = $("inputSuffixSplitter");
    const menuModeHint = $("menuModeHint");
    const shareInputFragments = $("shareInputFragments");
    const shareOutputFragments = $("shareOutputFragments");
    const focusDimming = $("focusDimming");
    const focusGrayscale = $("focusGrayscale");
    const focusDimmingValue = $("focusDimmingValue");
    const focusGrayscaleValue = $("focusGrayscaleValue");
    const menuSettingsStatus = $("menuSettingsStatus");
    const menuDefaults = window.MenuSettings.defaults;
    const replacementSliderKeys = ["replaceSameSyntax", "replaceDiffContrast"];
    const replacementRadioKeys = ["replaceDiffSyntax", "replaceDiffHighlight", "replaceDiffWhitespace"];
    const replacementKeys = [...replacementSliderKeys, ...replacementRadioKeys];

    let menuSettingsLoaded = false;
    let menuSaveRevision = 0;

    function setMenuSettingsStatus(message, kind) {
        menuSettingsStatus.textContent = message;
        menuSettingsStatus.dataset.state = kind;
    }

    async function saveMenuSettings(patch) {
        if (!menuSettingsLoaded) {
            setMenuSettingsStatus("Settings not saved: initial configuration could not be loaded.", "error");
            return;
        }

        const revision = ++menuSaveRevision;
        setMenuSettingsStatus("Saving settings...", "loading");

        try {
            const result = await window.copyTerminal.saveMenuSettings(patch);

            if (!result.ok) throw new Error(result.error);

            if (revision === menuSaveRevision) {
                setMenuSettingsStatus("Settings saved", "success");
            }
        } catch (error) {
            if (revision === menuSaveRevision) {
                setMenuSettingsStatus(`Save failed: ${error.message}`, "error");
            }
        }
    }

    function getReplacementSetting(key) {
        if (replacementSliderKeys.includes(key)) return $(key).valueAsNumber;
        return document.querySelector(`input[name="${key}"]:checked`).value;
    }

    function setReplacementSetting(key, value) {
        if (replacementSliderKeys.includes(key)) {
            $(key).value = String(value);
        } else {
            document.querySelector(`input[name="${key}"][value="${value}"]`).checked = true;
        }
    }

    function interpolate(from, to, amount) {
        return from + (to - from) * amount;
    }

    function contrastColor(normal, strong, contrast) {
        const target = contrast < 50 ? [17, 19, 24] : strong;
        const amount = contrast < 50 ? (50 - contrast) / 100 : (contrast - 50) / 50;

        return normal.map((channel, index) => Math.round(interpolate(channel, target[index], amount))).join(" ");
    }

    function updateReplacementAppearance() {
        const inputDocument = $("inputDocument");
        const attributes = inputDocument.dataset;
        const style = inputDocument.style;
        const same = getReplacementSetting("replaceSameSyntax");
        const contrast = getReplacementSetting("replaceDiffContrast");

        attributes.replaceSameMode = same === 0 ? "white" : same === 100 ? "syntax" : "blend";
        attributes.replaceDiffSyntax = getReplacementSetting("replaceDiffSyntax");
        attributes.replaceDiffHighlight = getReplacementSetting("replaceDiffHighlight");
        attributes.replaceDiffWhitespace = getReplacementSetting("replaceDiffWhitespace");

        const strength = same <= 100 ? same : 200 - same;

        style.setProperty("--replace-same-strength", `${strength}%`);
        style.setProperty("--replace-same-target", same <= 100 ? "#d8dee9" : "transparent");

        style.setProperty("--replace-removed-ink", contrastColor([239, 160, 160], [239, 65, 65], contrast));
        style.setProperty("--replace-added-ink", contrastColor([142, 214, 164], [45, 214, 85], contrast));

        const backgroundAlpha = contrast <= 50
            ? interpolate(0.12, 0.32, contrast / 50)
            : interpolate(0.32, 0.60, (contrast - 50) / 50);

        const underlineAlpha = contrast <= 50
            ? interpolate(0.35, 0.8, contrast / 50)
            : interpolate(0.8, 1, (contrast - 50) / 50);

        style.setProperty("--replace-background-alpha", String(backgroundAlpha));
        style.setProperty("--replace-underline-alpha", String(underlineAlpha));

        $("replaceSameSyntaxValue").value = same === 0 ? "White"
            : same === 100 ? "Syntax"
            : same === 200 ? "100% dimmed"
            : same < 100 ? `${same}% color`
            : `${same - 100}% dimmed`;

        $("replaceDiffContrastValue").value = contrast === 0 ? "Low"
            : contrast === 50 ? "Normal"
            : contrast === 100 ? "High"
            : contrast < 50 ? `${(50 - contrast) * 2}% lower`
            : `${(contrast - 50) * 2}% higher`;
    }

    function updateFocusAppearance() {
        const dimming = focusDimming.valueAsNumber;
        const grayscale = focusGrayscale.valueAsNumber;
        const documentStyle = $("inputDocument").style;

        documentStyle.setProperty("--agent-unfocused-opacity", String((100 - dimming) / 100));
        documentStyle.setProperty("--agent-unfocused-grayscale", `${grayscale}%`);

        focusDimmingValue.value = `${dimming}%`;
        focusGrayscaleValue.value = `${grayscale}%`;
    }

    focusDimming.addEventListener("input", updateFocusAppearance);
    focusGrayscale.addEventListener("input", updateFocusAppearance);

    focusDimming.addEventListener("change", () => {
        updateFocusAppearance();
        void saveMenuSettings({ focusDimming: focusDimming.valueAsNumber });
    });

    focusGrayscale.addEventListener("change", () => {
        updateFocusAppearance();
        void saveMenuSettings({ focusGrayscale: focusGrayscale.valueAsNumber });
    });

    $("focusAppearanceReset").addEventListener("click", () => {
        focusDimming.value = menuDefaults.focusDimming;
        focusGrayscale.value = menuDefaults.focusGrayscale;
        updateFocusAppearance();

        void saveMenuSettings({
            focusDimming: menuDefaults.focusDimming,
            focusGrayscale: menuDefaults.focusGrayscale
        });
    });

    // Native range input events do not reliably expose modifier keys.
    // Track Ctrl in capturing listeners before native slider processing.
    let snapModifier = false;

    for (const eventName of ["keydown", "keyup", "pointerdown", "pointermove", "pointerup"]) {
        document.addEventListener(eventName, event => {
            snapModifier = event.ctrlKey;
        }, true);
    }

    window.addEventListener("blur", () => { snapModifier = false; });

    for (const key of replacementSliderKeys) {
        const slider = $(key);
        const maximum = Number(slider.max);

        slider.addEventListener("input", () => {
            if (snapModifier) {
                slider.value = String(window.MenuSettings.snapToAnchor(slider.valueAsNumber, maximum));
            }

            updateReplacementAppearance();
        });

        slider.addEventListener("change", () => {
            updateReplacementAppearance();
            void saveMenuSettings({ [key]: slider.valueAsNumber });
        });

        slider.addEventListener("keydown", event => {
            if (!event.ctrlKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;

            event.preventDefault();

            const direction = ["ArrowRight", "ArrowUp"].includes(event.key) ? 1 : -1;
            const anchors = [0, maximum / 2, maximum];
            const value = slider.valueAsNumber;

            const next = direction > 0
                ? anchors.find(anchor => anchor > value) ?? maximum
                : anchors.slice().reverse().find(anchor => anchor < value) ?? 0;

            slider.value = String(next);
            slider.dispatchEvent(new Event("input", { bubbles: true }));
            slider.dispatchEvent(new Event("change", { bubbles: true }));
        });
    }

    for (const key of replacementRadioKeys) {
        for (const radio of document.querySelectorAll(`input[name="${key}"]`)) {
            radio.addEventListener("change", () => {
                updateReplacementAppearance();
                void saveMenuSettings({ [key]: getReplacementSetting(key) });
            });
        }
    }

    $("replaceAppearanceReset").addEventListener("click", () => {
        const patch = Object.fromEntries(replacementKeys.map(key => [key, menuDefaults[key]]));

        for (const [key, value] of Object.entries(patch)) {
            setReplacementSetting(key, value);
        }

        updateReplacementAppearance();
        void saveMenuSettings(patch);
    });

    updateFocusAppearance();
    updateReplacementAppearance();

    const inputFragments = window.FragmentState.create();
    const outputFragments = window.FragmentState.create();
    let hotfixOutputFragments = { prefix: "", suffix: "" };

    const appInfoPromise = window.copyTerminal.getAppInfo().catch(() => ({ version: "unknown", startedAt: "unknown" }));

    const sourceEditors = new Set([
        inputPrefix, shellInput, agentRawInput, hotfixInput, inputSuffix
    ]);

    document.querySelectorAll("textarea").forEach(textarea => {
        if (textarea.closest("#workspaceFindPanel")) return;

        window.LineEditor.attach(textarea, {
            preserveSource: sourceEditors.has(textarea) ||
                textarea === beforeOutput || textarea === afterOutput,
            managedHighlight: sourceEditors.has(textarea) || textarea === output,
            diagnostics: sourceEditors.has(textarea)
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
        rawOutputSpans: [],
        processedOutputSpans: [],
        displayedHistoryId: null,
        historyNavigationTarget: null,
        shellRun: null,
        viewBusy: false,
        preparing: false,
        invalidated: false
    };

    let paintedOutputSource = "";
    let paintedOutputView = null;
    let paintedOutputRanges = [];

    const outputRenderer = window.OutputRenderController.create({
        render: paintOutput
    });

    function getInputEditors(mode = state.mode) {
        return {
            prefix: inputPrefix,
            raw: mode === "hotfix" ? hotfixInput : mode === "agent" ? agentRawInput : shellInput,
            suffix: inputSuffix
        };
    }

    const documentHighlight = window.DocumentHighlight.create({
        getMode: () => state.mode,
        getParts: getInputSource,
        getEditors: getInputEditors,
        shellLanguage: nativeProfile.language
    });

    function getDiagnosticSnapshot() {
        const mode = state.mode;

        try {
            const parts = getEffectiveProtocolParts(mode);

            return { mode, source: combineParts(parts) };
        } catch (error) {
            return {
                mode,
                source: null,
                error: `Unable to validate edited input: ${error.message}`
            };
        }
    }

    function renderModuleDiagnosticDecorations(validation) {
        let projected = new Map();

        if (validation?.phase === "complete"
            && validation.snapshot.mode === state.mode
            && usesRenderedProtocol()
            && state.inputView !== "raw"
            && validation.result.diagnostics.length) {
            try {
                const originalParts = getInputSource(state.mode);
                const changes = window.AgentUI.getChanges();
                const effectiveParts = changes.length
                    ? window.AgentSource.applyChanges(originalParts, changes)
                    : originalParts;

                const effectiveSource = combineParts(effectiveParts);

                if (effectiveSource === validation.snapshot.source) {
                    const ranges = window.AgentSource.projectModuleRanges(
                        originalParts,
                        window.AgentUI.getOriginalModules(),
                        changes,
                        effectiveSource
                    );

                    projected = window.DiagnosticProjection.projectModuleDiagnostics(
                        ranges, validation.result.diagnostics
                    );
                }
            } catch {
                // Keep the summary available even when a rendered
                // source range cannot be mapped safely.
                projected = new Map();
            }
        }

        window.AgentUI.setModuleDiagnostics(projected);
    }

    function renderDiagnosticDecorations(validation) {
        renderModuleDiagnosticDecorations(validation);

        let projected = null;
        let activeEditors = null;

        if (validation?.phase === "complete"
            && validation.snapshot.mode === state.mode
            && state.inputView === "raw") {
            try {
                const document = window.HighlightProjection.projectSources(getInputSource(state.mode));

                if (document.source === validation.snapshot.source) {
                    projected = window.DiagnosticProjection.projectDiagnostics(
                        document, validation.result.diagnostics
                    );

                    activeEditors = getInputEditors(state.mode);
                }
            } catch {
                // A failed decoration must not interrupt editing or execution.
                projected = null;
                activeEditors = null;
            }
        }

        for (const editor of sourceEditors) {
            const key = activeEditors && Object.keys(activeEditors)
                .find(key => activeEditors[key] === editor);

            const region = key ? projected[key] : null;

            window.LineEditor.setDiagnostics(
                editor, region?.text ?? null, region?.diagnostics ?? []
            );
        }
    }

    function renderDiagnosticSummary(validation) {
        const indicator = $("inputDiagnostics");

        let kind = validation.phase;
        let message = "";
        let details = "";

        if (validation.phase === "pending") {
            message = "Checking syntax...";
        } else if (validation.phase === "unavailable") {
            message = "Validation unavailable";
            details = validation.result?.error ?? "";
        } else if (validation.phase === "complete") {
            const { diagnostics, omitted } = validation.result;

            const errors = diagnostics.filter(item => item.severity === "error").length;
            const warnings = diagnostics.length - errors;

            const counts = [];

            if (errors) counts.push(`${errors} ${errors === 1 ? "error" : "errors"}`);
            if (warnings) counts.push(`${warnings} ${warnings === 1 ? "warning" : "warnings"}`);
            if (omitted) counts.push(`${omitted} more`);

            kind = errors ? "error" : warnings ? "warning" : omitted ? "warning" : "valid";
            message = counts.length ? counts.join(" · ") : "Syntax OK";

            details = diagnostics.slice(0, 5).map(item =>
                `${item.severity === "error" ? "Error" : "Warning"}: ${item.message.slice(0, 400)}`
            ).join("\n");

            const remaining = diagnostics.length - Math.min(5, diagnostics.length) + omitted;

            if (remaining) details += `\n${remaining} additional diagnostics.`;
        }

        indicator.dataset.state = kind;
        indicator.textContent = message;
        indicator.title = details;

        renderDiagnosticDecorations(validation);
    }

    const liveDiagnostics = window.LiveDiagnostics.create({
        getSnapshot: getDiagnosticSnapshot,
        validate(mode, source) {
            if (mode === "hotfix") {
                return window.HotfixDiagnostics.diagnose(
                    source, window.copyTerminal.parseHotfixInput
                );
            }

            return mode === "agent"
                ? window.copyTerminal.diagnoseAgent(source)
                : window.copyTerminal.diagnoseShell(source);
        },
        render: renderDiagnosticSummary
    });

    for (const editor of sourceEditors) {
        editor.addEventListener("input", () => {
            clearHistoryNavigation();
            refreshInputState();
        });
    }

    function refreshEditedAgentInput() {
        clearHistoryNavigation();
        refreshInvalidation();
        workspaceFindPanel?.requestRefresh();
    }

    $("agentInputArea").addEventListener("input", refreshEditedAgentInput);
    $("agentInputArea").addEventListener("change", refreshEditedAgentInput);

    function refreshRunControls() {
        const usingHotfix = state.mode === "hotfix";

        runButton.disabled = state.isRunning || state.preparing || state.invalidated || fileOperation;
        refreshSkillControl();
        window.InteractiveProcess.setOptionDisabled(usingHotfix || state.isRunning || state.preparing);
        toolsInputModeButton.disabled = !usesRenderedProtocol() || state.invalidated;
        gridInputModeButton.disabled = toolsInputModeButton.disabled;
        workspaceFindPanel?.requestRefresh();
    }

    function refreshInvalidation() {
        let offset = null;
        let source = "";

        if (state.mode === "agent") {
            try {
                source = combineParts(getEffectiveAgentParts());
            } catch {
                // Unserializable edits remain in Tools and are rejected
                // during run preparation. Do not mutate or discard them.
                source = getAgentRawSource();
            }

            offset = window.AgentProtocol.findInvalidation(source);
        }

        state.invalidated = offset !== null;

        $("inputPanel").classList.toggle("agent-invalidated", state.invalidated);

        const message = state.invalidated
            ? `Invalidated batch · line ${source.slice(0, offset).split(/\r\n|\r|\n/).length}`
            : "";

        const indicator = $("inputInvalidation");

        if (indicator.textContent !== message) {
            indicator.textContent = message;
        }

        indicator.title = state.invalidated
            ? "Explicit invalidation marker present. Execution and rendered view conversion are blocked."
            : "";

        refreshRunControls();
        liveDiagnostics.refresh();

        // Identical combined source can have a different arrangement
        // across regions or become visible after switching input views.
        renderDiagnosticDecorations(liveDiagnostics.getState());
    }

    const originalAgentModeTitle = agentModeButton.title;

    const wrongMode = window.WrongMode.create({
        language: nativeProfile.language,
        getSnapshot: () => ({
            mode: state.mode,
            source: state.mode === "shell"
                ? combineParts(getInputSource("shell")) : ""
        }),
        render(result) {
            agentModeButton.classList.toggle("wrong-mode-warning", Boolean(result));

            agentModeButton.title = result
                ? `${result.message} Current input is in ${nativeProfile.workspaceLabel} mode. Check whether Agent mode is intended.`
                : originalAgentModeTitle;
        }
    });

    function refreshInputState() {
        refreshInvalidation();
        documentHighlight.refresh();
        wrongMode.refresh();
        workspaceFindPanel?.requestRefresh();
    }

    function setStatus(message, kind = "") {
        status.textContent = message;
        status.title = String(message ?? "");
        status.dataset.state = kind;
    }

    const gitStatus = $("gitStatus");

    const gitStatusController = gitStatus && window.CopyTerminalGitStatus
        && typeof window.copyTerminal.getGitTracking === "function"
        ? window.CopyTerminalGitStatus.createGitStatusController({
            readRoot: () => rootFolder.value.trim(),
            getTracking: cwd => window.copyTerminal.getGitTracking(cwd),
            render: tracking => {
                gitStatus.hidden = !tracking;
                gitStatus.textContent = window.CopyTerminalGitStatus.formatGitStatus(tracking);
                gitStatus.title = tracking?.error ?? tracking?.summary ?? "";
            }
        })
        : null;

    rootFolder.addEventListener("input", () => {
        rootFolder.dataset.rootDirty = "true";
        gitStatusController?.schedule();
    });
    rootFolder.addEventListener("change", () => gitStatusController?.rootChanged());
    rootFolder.addEventListener("copyterminal-root-changed", () => gitStatusController?.rootChanged());

    const removeAgentRegistryListener = window.copyTerminal.onAgentRegistryChanged(() => {
        if (state.mode === "agent") {
            // Preserve unsynchronized rendered edits, source fragments,
            // selection and History. Only invalidate diagnostic results.
            liveDiagnostics.refresh(true);
        }
    });

    window.addEventListener("beforeunload", () => {
        removeAgentRegistryListener();
        gitStatusController?.dispose();
        liveDiagnostics.dispose();
        documentHighlight.dispose();
        wrongMode.dispose();
        outputRenderer.dispose();
    });

    if (rootFolder.value.trim()) {
        void gitStatusController?.refresh();
    }


    function displayWorkspaceDiagnostic(diagnostic) {
        // A pre-execution diagnostic is not part of an execution.
        // Never append it to History or to an active process transcript.
        if (state.isRunning) return false;

        state.displayedHistoryId = null;
        refreshFileCopy();
        clearHistoryNavigation();

        state.rawOutput = diagnostic;
        state.processedOutput = diagnostic;
        window.OutputModel.resetMetadata(state, { kind: "error" });

        renderOutput();
        output.scrollTop = 0;
        output.scrollLeft = 0;
        ensureLineEditorRefresh(output);
        return true;
    }

    function reportWorkspaceError(summary, detail) {
        const diagnostic = String(detail ?? "Unknown error.");
        const displayed = displayWorkspaceDiagnostic(`[${summary}]\r\n\r\n${diagnostic}`);
        setStatus(displayed ? `${summary} · See output` : summary, "error");

        // A late asynchronous rejection must not overwrite running output.
        // Retain its full explanation as a tooltip in that case.
        if (!displayed) status.title = diagnostic;
    }

    function reportAgentParseError(result, source, action) {
        const diagnostic = window.AgentDiagnostics.formatParseError(result, source, action);
        const displayed = displayWorkspaceDiagnostic(diagnostic);

        setStatus(result.code === "AGENT_INVALIDATED"
            ? "Agent batch invalidated"
            : "Agent syntax error", "error");
        if (!displayed) status.title = diagnostic;
    }

    function setRunning(running) {
        state.isRunning = running;
        window.ExecutionMonitor.setRunning(running ? state.mode : null);
        refreshFileCopy();

        if (!running) window.InteractiveProcess.finishRun();

        rootFolder.readOnly = running;
        browseButton.disabled = running;
        refreshRunControls();
        stopButton.disabled = !running;
        refreshSharingControls();
    }

    function ensureLineEditorRefresh(...nodes) {
        for (const node of nodes) {
            if (node) window.LineEditor.refresh(node);
        }
    }

    function readPair(prefix, suffix) {
        return {
            prefix: window.LineEditor.getValue(prefix),
            suffix: window.LineEditor.getValue(suffix)
        };
    }

    function writePair(pair, prefix, suffix) {
        window.LineEditor.setValue(prefix, pair.prefix);
        window.LineEditor.setValue(suffix, pair.suffix);

        if (prefix === beforeOutput) refreshEditedOutputFragment();
    }

    function saveActiveFragments() {
        if (state.mode === "hotfix") {
            hotfixOutputFragments = readPair(beforeOutput, afterOutput);
            return;
        }

        inputFragments.set(state.mode, readPair(inputPrefix, inputSuffix));
        outputFragments.set(state.mode, readPair(beforeOutput, afterOutput));
    }

    function loadActiveFragments() {
        if (state.mode === "hotfix") {
            writePair({ prefix: "", suffix: "" }, inputPrefix, inputSuffix);
            writePair(hotfixOutputFragments, beforeOutput, afterOutput);
            return;
        }

        writePair(inputFragments.get(state.mode), inputPrefix, inputSuffix);
        writePair(outputFragments.get(state.mode), beforeOutput, afterOutput);
    }

    function getInputSource(mode = state.mode) {
        if (mode === "hotfix") {
            return {
                prefix: "",
                raw: window.LineEditor.getValue(hotfixInput),
                suffix: ""
            };
        }

        const fragments = state.mode !== "hotfix" &&
            (mode === state.mode || inputFragments.isShared())
            ? readPair(inputPrefix, inputSuffix)
            : inputFragments.get(mode);

        return {
            ...fragments,
            raw: window.LineEditor.getValue(getInputEditors(mode).raw)
        };
    }

    function getOutputSource(mode = state.mode) {
        if (mode === "hotfix") {
            return state.mode === "hotfix"
                ? readPair(beforeOutput, afterOutput)
                : { ...hotfixOutputFragments };
        }

        return state.mode !== "hotfix" &&
            (mode === state.mode || outputFragments.isShared())
            ? readPair(beforeOutput, afterOutput)
            : outputFragments.get(mode);
    }

    function refreshSharingControls() {
        shareInputFragments.checked = inputFragments.isShared();
        shareOutputFragments.checked = outputFragments.isShared();

        shareInputFragments.disabled = state.mode === "hotfix" || state.isRunning ||
            (state.mode === "agent" && state.inputView !== "raw");

        shareOutputFragments.disabled = state.mode === "hotfix" || state.isRunning;
    }

    function changeFragmentSharing(kind, enabled) {
        if (state.mode === "hotfix" || state.isRunning || state.preparing || state.viewBusy ||
            (kind === "input" && state.mode === "agent" && state.inputView !== "raw")) {
            refreshSharingControls();
            return false;
        }

        saveActiveFragments();

        const fragments = kind === "input" ? inputFragments : outputFragments;
        const modeName = state.mode === "shell" ? nativeProfile.workspaceLabel : "Agent";
        const otherName = state.mode === "shell" ? "Agent" : nativeProfile.workspaceLabel;

        if (enabled !== fragments.isShared() && fragments.hasConflict()) {
            const message = enabled
                ? `${nativeProfile.workspaceLabel} and Agent have different ${kind} fragments.\n\nShare the current ${modeName} values? Independent values will be retained while sharing is enabled.`
                : `Keep the current shared ${kind} values in ${modeName} and restore the previously saved ${otherName} values?`;

            if (!window.confirm(message)) {
                refreshSharingControls();
                return false;
            }
        }

        const pair = fragments.setShared(state.mode, enabled);

        if (kind === "input") {
            writePair(pair, inputPrefix, inputSuffix);
            refreshInputState();
        } else {
            writePair(pair, beforeOutput, afterOutput);
        }

        refreshSharingControls();
        setStatus(`${kind === "input" ? "Input" : "Output"} fragments ${enabled ? "shared" : "independent"}`, "success");

        return true;
    }

    function combineParts(parts) {
        return window.HighlightProjection.projectSources(parts).source;
    }

    function getShellCombinedInput() { return combineParts(getInputSource("shell")); }
    function getAgentRawSource() { return combineParts(getInputSource("agent")); }

    let activeHotfix = null;

    const hotfixPublication = window.HotfixPublication.createCoordinator({
        getParts: () => getInputSource("agent"),

        captureRevision() {
            return Object.freeze({
                raw: window.LineEditor.capture(agentRawInput),
                fragments: inputFragments.getRevision()
            });
        },

        matchesRevision(revision) {
            return state.mode === "hotfix" &&
                inputFragments.getRevision() === revision.fragments &&
                window.LineEditor.matchesCapture(agentRawInput, revision.raw);
        },

        applyRaw(source, revision) {
            return window.LineEditor.applyExact(agentRawInput, source, revision.raw);
        }
    });

    function usesRenderedProtocol(mode = state.mode) {
        return mode === "agent" || mode === "hotfix";
    }

    function getEffectiveProtocolParts(mode = state.mode) {
        const parts = getInputSource(mode);

        if (!usesRenderedProtocol(mode) || state.mode !== mode ||
            state.inputView === "raw") return parts;

        if (window.AgentUI.getProtocolMode() !== mode) {
            throw new Error("Rendered document belongs to another protocol.");
        }

        const changes = window.AgentUI.getChanges();

        return changes.length ? window.AgentSource.applyChanges(parts, changes) : parts;
    }

    function getEffectiveAgentParts() {
        return getEffectiveProtocolParts("agent");
    }

    function applySourceParts(parts, mode = state.mode) {
        if (mode === "hotfix") {
            if (parts.prefix || parts.suffix) {
                throw new Error("Hotfix instructions do not support input fragments.");
            }

            window.LineEditor.setValue(hotfixInput, parts.raw ?? "");
            refreshInputState();
            return;
        }

        const pair = { prefix: parts.prefix ?? "", suffix: parts.suffix ?? "" };

        inputFragments.set(mode, pair);
        window.LineEditor.setValue(getInputEditors(mode).raw, parts.raw ?? "");

        if (state.mode !== "hotfix" &&
            (mode === state.mode || inputFragments.isShared())) {
            writePair(pair, inputPrefix, inputSuffix);
        }

        refreshInputState();
    }

    // Changes are applied to original source spans, never to a regenerated document.
    // Prefix/raw/suffix are independent editors: cross-editor changes must be made in Raw.
    function syncRenderedInput() {
        if (!usesRenderedProtocol() || state.inputView === "raw") return;

        const mode = state.mode;
        const parts = getEffectiveProtocolParts(mode);

        // Finish the view transition before writing synchronized source.
        // refreshInputState must not apply the same rendered changes twice.
        showInputView("raw");
        applySourceParts(parts, mode);
    }

    function refreshOutputNumbering() {
        const editors = [beforeOutput, output, afterOutput];

        const maximum = Math.max(...editors.map(
            editor => editor.value.split("\n").length
        ));

        const digits = Math.max(2, String(maximum).length);

        for (const editor of editors) {
            window.LineEditor.setLineNumbers(editor, 1, digits);
        }

        const container = window.LineEditor.getContainer(output);
        const gutterWidth = container.style.getPropertyValue("--line-editor-gutter-width");

        if (gutterWidth) {
            $("outputDocument").style.setProperty("--workspace-gutter-width", gutterWidth);
        }
    }

    function refreshEditedOutputFragment() {
        refreshOutputNumbering();
        workspaceFindPanel?.requestRefresh();
    }

    beforeOutput.addEventListener("input", refreshEditedOutputFragment);
    afterOutput.addEventListener("input", refreshEditedOutputFragment);

    function updateOutputCount() {
        const value = output.value;
        const lines = value.length ? value.split(/\r\n|\r|\n/).length : 0;
        outputCount.textContent = `${value.length.toLocaleString()} chars · ${lines.toLocaleString()} lines`;
    }

    function revealHistoryOutput(preserveViewport = false) {
        const target = state.historyNavigationTarget;

        if (!target || target.entryId !== state.displayedHistoryId) return false;

        const result = window.RunHistory.getOutputTarget(
            target.entryId, target.nodeId, state.outputView, paintedOutputSource.length
        );

        if (!result) {
            window.HistoryRange.clear(output);
            return false;
        }

        const ranges = window.HistoryNavigation.projectOutputRanges(
            paintedOutputSource, result.ranges, paintedOutputRanges
        );

        const previousKind = target.outputKind;

        const reveal = !preserveViewport
            || target.outputView !== state.outputView
            || previousKind !== result.kind;

        target.outputKind = result.kind;
        target.outputView = state.outputView;

        const title = state.outputView === "raw" ? "Raw output" : "Processed output";

        let message = result.message;

        if (result.ranges.length && !ranges.length) {
            message = "Selected output has no visible characters";
        }

        outputCenterTitle.textContent = message ? `${title} · ${message}` : title;
        outputCenterTitle.title = message;

        if (!ranges.length) {
            window.HistoryRange.clear(output);

            if (reveal) output.setSelectionRange(0, 0);

            return false;
        }

        if (reveal) {
            window.WorkspaceLayout.revealPanel("outputPanel");
        }

        if (result.kind === "boundary") {
            // Highlight only the first available line of the actual
            // fallback range, not the entire neighbouring invocation.
            const first = ranges[0];
            const newline = output.value.indexOf("\n", first.start);

            ranges.splice(0, ranges.length, {
                start: first.start,
                end: newline < 0 ? first.end : Math.min(first.end, newline + 1)
            });
        }

        return window.HistoryRange.reveal(output, ranges, {
            scroll: reveal,
            select: reveal,
            fallback: result.kind !== "exact"
        });
    }

    function paintOutput(preserveViewport = false) {
        const raw = state.outputView === "raw";
        const source = raw ? state.rawOutput : state.processedOutput;
        const spans = raw ? state.rawOutputSpans : state.processedOutputSpans;
        const model = window.OutputModel;

        const projection = model.projectDisplayOutput(source, spans, window.Prism);
        const text = projection?.text ?? window.EditorSource.normalizeEditorText(source);
        const hiddenRanges = projection?.hiddenRanges ?? [];

        const previousText = output.value;
        const selectionStart = output.selectionStart;
        const selectionEnd = output.selectionEnd;
        const selectionDirection = output.selectionDirection;

        const previousTop = output.scrollTop;
        const previousLeft = output.scrollLeft;

        const hadSelection = selectionStart !== selectionEnd;
        const atBottom = output.scrollHeight - output.clientHeight - previousTop <= 3;

        // Compare original source snapshots rather than display text.
        // Completing a split ANSI sequence can remove characters from
        // the previously displayed tail without replacing the source.
        const extendsPrevious = preserveViewport
            && paintedOutputView === state.outputView
            && source.startsWith(paintedOutputSource);

        const followTail = !extendsPrevious
            || (atBottom && !hadSelection && !state.historyNavigationTarget);

        let nextStart = selectionStart;
        let nextEnd = selectionEnd;

        if (extendsPrevious) {
            const sourceStart = model.mapDisplayOffset(
                selectionStart, paintedOutputRanges, true
            );

            const sourceEnd = hadSelection
                ? model.mapDisplayOffset(selectionEnd, paintedOutputRanges, false)
                : sourceStart;

            nextStart = model.mapSourceOffset(sourceStart, hiddenRanges);
            nextEnd = model.mapSourceOffset(sourceEnd, hiddenRanges);
        }

        window.LineEditor.setProjection(output, null);

        if (previousText !== text) {
            window.WorkspaceFindDecoration.clear(output);
            output.value = text;

            if (extendsPrevious) {
                output.setSelectionRange(
                    nextStart, Math.max(nextStart, nextEnd), selectionDirection
                );
            }
        }

        paintedOutputSource = source;
        paintedOutputView = state.outputView;
        paintedOutputRanges = hiddenRanges;

        ensureLineEditorRefresh(output);
        refreshOutputNumbering();
        updateOutputCount();

        if (projection?.text === output.value) {
            window.LineEditor.setProjection(output, projection);
        }

        output.scrollTop = followTail ? output.scrollHeight : previousTop;
        output.scrollLeft = extendsPrevious ? previousLeft : 0;

        ensureLineEditorRefresh(output);

        outputCenterTitle.textContent = raw ? "Raw output" : "Processed output";
        outputCenterTitle.title = "";

        revealHistoryOutput(preserveViewport);

        workspaceFindPanel?.refreshOutput({
            previousText,
            previousStart: selectionStart,
            previousEnd: selectionEnd,
            nextStart: output.selectionStart,
            nextEnd: output.selectionEnd,
            preserveSelection: extendsPrevious && hadSelection
        });
    }

    function renderOutput() {
        outputRenderer.renderNow();
    }

    function appendStructuralOutput(text) {
        appendOutput(text, "ui", text, { kind: "structural" });
    }

    function appendOutput(value, stream = "ui", processedValue = value, metadata = {}) {
        const text = String(value ?? "");
        const processedText = String(processedValue ?? "");

        if (!text && !processedText) return;

        window.RunHistory.appendOutput(text, stream, processedText, metadata);

        if (stream === "diagnostic") return;

        window.OutputModel.appendMetadata(state, text, processedText, metadata);

        state.rawOutput += text;
        state.processedOutput += processedText;

        const visibleAddition = state.outputView === "raw" ? text : processedText;

        if (!visibleAddition) return;

        outputRenderer.request();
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

    function finishShellRun({ code, signal, gitTracking }) {
        if (!state.shellRun) return;

        const run = state.shellRun;
        state.shellRun = null;
        const finishedAt = Date.now();
        const duration = ((finishedAt - run.startedAt) / 1000).toFixed(2);

        appendStructuralOutput([
            "",
            "========== RUN SUFFIX ==========",
            `Exit code: ${code ?? "n/a"}`,
            `Signal: ${signal ?? "none"}`,
            `Duration: ${duration} seconds`,
            `Run output: ${run.outputChars.toLocaleString()} characters`,
            ...(gitTracking?.summary ? [gitTracking.summary] : []),
            `Finished: ${new Date(finishedAt).toLocaleString()}`,
            "========== END RUN ==========",
            ""
        ].join("\r\n"));
    }

    function finishRunOutput() {
        if (state.runOutputSuffix) appendOutput(state.runOutputSuffix);
        state.runOutputSuffix = "";

        outputRenderer.flush();
    }

    function showInputView(view) {
        if (state.inputView !== view) clearHistoryNavigation();

        state.inputView = view;

        const buttons = {
            raw: rawInputModeButton,
            tools: toolsInputModeButton,
            grid: gridInputModeButton
        };

        for (const [name, button] of Object.entries(buttons)) {
            const selected = view === name;

            button.classList.toggle("selected", selected);
            button.setAttribute("aria-pressed", String(selected));
        }

        updateInputLayout();
    }

    async function setInputView(view) {
        if (!["raw", "tools", "grid"].includes(view)) return false;
        if (!usesRenderedProtocol() || state.viewBusy || state.preparing || state.isRunning) return false;
        if (view !== "raw" && state.invalidated) return false;
        if (state.inputView === view) return true;

        state.viewBusy = true;

        try {
            if (view === "raw") {
                try {
                    syncRenderedInput();
                } catch (error) {
                    if (!window.confirm(`${error.message}\n\nDiscard unsaved rendered edits and return to Raw?`)) throw error;

                    window.AgentUI.clear();
                    showInputView("raw");
                }

                return true;
            }

            if (state.inputView !== "raw") {
                if (!window.AgentUI.setPresentation(view)) return false;

                showInputView(view);

                return true;
            }

            const mode = state.mode;
            const source = combineParts(getInputSource(mode));
            const parsed = await (mode === "hotfix"
                ? window.copyTerminal.parseHotfixInput(source)
                : window.copyTerminal.parseAgentInput(source));

            if (state.mode !== mode || source !== combineParts(getInputSource(mode))) {
                return false;
            }

            if (!parsed.ok) {
                if (mode === "hotfix") {
                    reportWorkspaceError("Hotfix syntax error", `${parsed.error}\r\n\r\nCorrect the instructions in Raw.`);
                } else {
                    reportAgentParseError(parsed, source, view === "grid" ? "Grid" : "Tools");
                }

                return false;
            }

            window.AgentUI.setProtocolMode(mode);
            window.AgentUI.rebaseModules(parsed.modules, view);
            showInputView(view);

            return true;
        } catch (error) {
            setStatus(error.message, "error");
            return false;
        } finally {
            state.viewBusy = false;
            workspaceFindPanel?.requestRefresh();
        }
    }

    function updateInputLayout() {
        const usingRendered = usesRenderedProtocol() && state.inputView !== "raw";
        const usingAgentRaw = state.mode === "agent" && state.inputView === "raw";
        const usingHotfix = state.mode === "hotfix";

        hotfixInputArea.hidden = !usingHotfix || usingRendered;
        shellInputArea.hidden = state.mode !== "shell";
        agentRawInputArea.hidden = !usingAgentRaw;
        agentRenderedArea.hidden = !usingRendered;
        $("inputDocument").classList.toggle("rendered-document", usingRendered);

        inputPrefixBlock.hidden = usingRendered || usingHotfix;
        inputPrefixSplitter.hidden = usingRendered || usingHotfix;
        inputSuffixBlock.hidden = usingRendered || usingHotfix;
        inputSuffixSplitter.hidden = usingRendered || usingHotfix;

        refreshRunControls();
        $("inputViewToggle").hidden = !usesRenderedProtocol();
        $("globalIgnorePanel").hidden = state.mode !== "agent";

        if (usingHotfix) {
            inputCenterTitle.textContent = usingRendered
                ? state.inputView === "grid" ? "Hotfix Grid" : "Hotfix Tools"
                : "Hotfix instructions";
            menuModeHint.textContent = "Hotfix corrects the saved Agent document without executing it. Successful Fix clears the instructions and returns to Agent Raw. Failed corrections remain available for editing.";
        } else if (state.mode === "shell") {
            inputCenterTitle.textContent = "Raw input";
            menuModeHint.textContent = `${nativeProfile.workspaceLabel} joins nonempty input regions with a newline when needed.`;
        } else if (usingRendered) {
            const grid = state.inputView === "grid";

            inputCenterTitle.textContent = grid ? "Grid input" : "Rendered input";
            menuModeHint.textContent = "Agent Tools and Grid share module editors and synchronize edits to the original source before validation and execution.";
        } else {
            inputCenterTitle.textContent = "Raw input";
            menuModeHint.textContent = "Agent joins nonempty input regions with a newline when needed, preserving the original markers.";
        }

        menuModeHint.title = menuModeHint.textContent;
        refreshSharingControls();

        ensureLineEditorRefresh(inputPrefix, shellInput, agentRawInput, hotfixInput, inputSuffix);
        window.WorkspaceLayout.refresh();

        refreshInputState();
    }

    function setMode(newMode) {
        if (!["shell", "agent", "hotfix"].includes(newMode)) return false;
        if (state.viewBusy || state.preparing || state.isRunning) return false;
        if (usesRenderedProtocol() && state.inputView !== "raw" && newMode !== state.mode) {
            try { syncRenderedInput(); } catch (error) { setStatus(error.message, "error"); return false; }
        }

        if (state.mode !== newMode) {
            clearHistoryNavigation();

            if (usesRenderedProtocol(newMode)) {
                window.AgentUI.setProtocolMode(newMode);
            }

            saveActiveFragments();
            state.mode = newMode;
            loadActiveFragments();
        }

        shellModeButton.classList.toggle("selected", newMode === "shell");
        agentModeButton.classList.toggle("selected", newMode === "agent");
        shellModeButton.setAttribute("aria-pressed", String(newMode === "shell"));
        agentModeButton.setAttribute("aria-pressed", String(newMode === "agent"));
        hotfixModeButton.classList.toggle("selected", newMode === "hotfix");
        hotfixModeButton.setAttribute("aria-pressed", String(newMode === "hotfix"));

        document.body.dataset.executionMode = newMode;
        runButton.textContent = newMode === "hotfix" ? "Fix" : "Run";
        runButton.classList.toggle("hotfix-action", newMode === "hotfix");

        if (!usesRenderedProtocol(newMode)) {
            state.inputView = "raw";
        }

        showInputView(state.inputView);
        return true;
    }

    function clearHistoryNavigation() {
        state.historyNavigationTarget = null;

        outputCenterTitle.textContent = state.outputView === "raw"
            ? "Raw output" : "Processed output";

        outputCenterTitle.title = "";

        window.HistoryRange.clearAll();
        window.AgentUI.clearHistoryTarget();
        window.RunHistory.clearNavigation();
    }

    function navigateHistoryEntry(entry, node) {
        const navigation = window.HistoryNavigation;

        let parts = null;
        let source = null;

        try {
            parts = getEffectiveProtocolParts();

            source = combineParts(parts);
        } catch {
            // Invalid unsynchronized rendered edits must never be
            // discarded simply because history navigation was requested.
        }

        const error = navigation.validateSnapshot(entry, {
            busy: state.preparing || state.viewBusy,
            historyId: state.displayedHistoryId,
            mode: state.mode,
            source,
            rawOutput: state.rawOutput,
            processedOutput: state.processedOutput
        });

        if (error) {
            setStatus(error, "error");
            return false;
        }

        const target = navigation.resolveNavigationInput(entry, node, source.length);

        window.HistoryRange.clearAll();
        window.AgentUI.clearHistoryTarget();

        let inputSelected = false;

        if (target && state.inputView === "raw") {
            const selections = navigation.projectInputRange(parts, source, target.range);

            if (selections?.length) {
                const editors = getInputEditors();

                // Reveal all participating fragments before calculating
                // scroll positions, because opening one changes the
                // available height of the other editors.
                for (const selection of selections) {
                    window.WorkspaceLayout.revealInputRegion(selection.key);
                }

                for (const selection of selections) {
                    const editor = editors[selection.key];

                    inputSelected = window.HistoryRange.reveal(editor, [
                        { start: selection.start, end: selection.end }
                    ], { fallback: target.fallback }) || inputSelected;
                }
            }
        } else if (target && usesRenderedProtocol()) {
            // Only reuse an existing rendered module when its original
            // parser coordinates agree with the historical invocation.
            const original = window.AgentUI.getOriginalModules()[target.moduleIndex];

            if (original?.sourceStart === target.range.start
                && original?.sourceEnd === target.range.end
                && combineParts(getInputSource(state.mode)) === source) {
                if (window.WorkspaceLayout.revealPanel("inputPanel")) {
                    inputSelected = window.AgentUI.revealModule(target.moduleIndex, {
                        fallback: target.fallback
                    });
                }
            }
        }

        state.historyNavigationTarget = {
            entryId: entry.id,
            nodeId: node.id,
            outputKind: null,
            outputView: null
        };

        // Flush the latest buffered display before using its exact
        // physical-to-visible coordinate mapping.
        renderOutput();

        if (!state.isRunning) {
            const outputSelected = [
                "exact", "section-summary", "boundary", "whole-shell", "parent-tool",
                "omission-footer", "skip-policy"
            ].includes(state.historyNavigationTarget.outputKind);

            const locations = [
                inputSelected ? entry.mode === "shell" ? "whole script"
                    : target?.fallback && node.kind !== "tool" && node.id !== "agent-section-0"
                        ? "containing invocation" : "input"
                    : null,
                outputSelected ? "output" : null
            ].filter(Boolean);

            setStatus(locations.length
                ? `Selected history ${locations.join(" and ")} · ${node.title}`
                : `Selected history entry · ${node.title}`,
                "success");
        }

        return true;
    }

    let historicalAgentBindings = null;

    function confirmHistoricalToolVersions(modules) {
        if (!historicalAgentBindings) return true;

        const differences = new Map();

        for (const module of modules) {
            if (module.dynamicTool !== true || !historicalAgentBindings.has(module.type)) continue;

            const before = historicalAgentBindings.get(module.type);
            const after = module.dynamicBinding;

            if (!after) throw new Error(`Missing prepared version for ${module.type}.`);

            if (!before || ["root", "directory", "fingerprintVersion", "fingerprint"].some(key => before[key] !== after[key])) {
                differences.set(module.type, { before, after });
            }
        }

        if (!differences.size) return true;

        const describe = binding => binding
            ? `${JSON.stringify(binding.directory)}\nSHA-256: ${binding.fingerprint}`
            : "Historical version was not recorded.";

        const details = [...differences].map(([id, { before, after }]) =>
            `${id}\nHistorical: ${describe(before)}\nCurrent: ${describe(after)}`).join("\n\n");

        return window.confirm(`The restored Agent document references different dynamic tool versions.\n\n${details}\n\nRun using the currently approved versions?`);
    }

    window.RunHistory.init(entry => {
        if (!setMode(entry.mode)) return;

        if (entry.mode === "agent") {
            historicalAgentBindings = Array.isArray(entry.input)
                ? new Map(entry.input.filter(module => module.dynamicTool === true).map(module => [module.type, module.dynamicBinding ?? null])) : null;
        }

        showInputView("raw");

        if (usesRenderedProtocol(entry.mode)) {
            window.AgentUI.clear();
        }

        if (entry.inputSource) applySourceParts(entry.inputSource, entry.mode);
        else applySourceParts({ prefix: "", raw: String(entry.input ?? ""), suffix: "" }, entry.mode);

        // History stores the exact source and its corresponding parsed modules.
        // Restore them together instead of reusing unrelated live form state.
        if (usesRenderedProtocol(entry.mode) && !state.invalidated && entry.inputSource
            && Array.isArray(entry.input) && ["tools", "grid"].includes(entry.inputView)) {
            window.AgentUI.loadModules(entry.input, entry.inputView, entry.selectedModule ?? 0);
            showInputView(entry.inputView);
        }

        if (entry.outputSource) {
            if (entry.mode === "hotfix") {
                hotfixOutputFragments = { ...entry.outputSource };
            } else {
                outputFragments.set(entry.mode, entry.outputSource);
            }

            writePair(entry.outputSource, beforeOutput, afterOutput);
        }

        state.displayedHistoryId = entry.id;
        refreshFileCopy();
        clearHistoryNavigation();

        state.rawOutput = entry.rawOutput ?? "";
        state.processedOutput = entry.processedOutput ?? "";
        window.OutputModel.restoreMetadata(state, entry);
        setOutputView(entry.outputView ?? "processed");
        refreshSkillControl();
        setStatus(`Loaded ${entry.mode} history`, "success");
    }, navigateHistoryEntry);

    window.copyTerminal.onOutput(value => {
        if (value?.event) {
            if (value.event === "root-changed" && state.isRunning
                && state.mode === "agent" && typeof value.root === "string") {
                rootFolder.value = value.root;
                rootFolder.dataset.rootSource = "agent";
                rootFolder.dataset.rootDirty = "false";

                // Refresh root-dependent UI without invoking the manual
                // root persistence or temporary authorization handlers.
                rootFolder.dispatchEvent(new Event("copyterminal-root-changed"));
            }

            window.RunHistory.handleEvent(value);

            // A section can finish without producing additional visible
            // output, especially when its processed budget is zero.
            if (state.historyNavigationTarget) outputRenderer.request();

            return;
        }

        const text = String(value?.text ?? "");
        const stream = value?.stream ?? "agent";

        // Ordinary Shell output is untransformed. Both Shell and Agent may
        // supply processedText, including processed-only and raw-only frames.
        const processedText = value?.processedText ?? text;

        if (state.shellRun && stream !== "diagnostic") {
            state.shellRun.outputChars += text.length;
        }

        appendOutput(text, stream, processedText, value);
    });

    window.copyTerminal.onExit(result => {
        if (result.mode === "hotfix") {
            if (activeHotfix) finishHotfix(result);
            return;
        }

        const { code, signal, gitTracking, testResults, interactionArchive, fileRegistration, reminderReport } = result;

        finishShellRun({ code, signal, gitTracking });

        void gitStatusController?.refresh();
        finishRunOutput();
        window.RunHistory.setFileRegistration(fileRegistration);
        // Agent settlement is authoritative, even if Stop was requested
        // while advisory evaluation or completion delivery was pending.
        const completionSignal = state.mode === "agent" || !state.stopRequested ? signal : "stopped";
        window.RunHistory.finish({
            code, signal: completionSignal, testResults, interactionArchive,
            reminderReport: completionSignal ? undefined : reminderReport
        });

        // History finalizes partial Shell lines and execution states
        // after finishRunOutput has flushed the visible text.
        if (state.historyNavigationTarget) revealHistoryOutput(true);

        setRunning(false);

        if (completionSignal === "stopped") {
            setStatus("Stopped");
        } else if (code === 0) {
            setStatus("Finished · exit 0", "success");
        } else {
            setStatus(`Finished · exit ${code ?? signal ?? "unknown"}`, "error");
        }

        state.stopRequested = false;
    });

    shareInputFragments.addEventListener("change", () => {
        if (changeFragmentSharing("input", shareInputFragments.checked)) {
            void saveMenuSettings({ shareInputFragments: inputFragments.isShared() });
        }
    });

    shareOutputFragments.addEventListener("change", () => {
        if (changeFragmentSharing("output", shareOutputFragments.checked)) {
            void saveMenuSettings({ shareOutputFragments: outputFragments.isShared() });
        }
    });

    shellModeButton.addEventListener("click", () => setMode("shell"));
    agentModeButton.addEventListener("click", () => setMode("agent"));
    hotfixModeButton.addEventListener("click", () => setMode("hotfix"));
    toolsInputModeButton.addEventListener("click", () => void setInputView("tools"));
    gridInputModeButton.addEventListener("click", () => void setInputView("grid"));
    rawInputModeButton.addEventListener("click", () => void setInputView("raw"));
    processedOutputModeButton.addEventListener("click", () => setOutputView("processed"));
    rawOutputModeButton.addEventListener("click", () => setOutputView("raw"));

    let pendingManualRootSave = null;

    function commitManualRoot() {
        if (pendingManualRootSave) return pendingManualRootSave;

        if (state.preparing || state.isRunning || state.viewBusy
            || rootFolder.dataset.rootDirty !== "true") {
            return Promise.resolve(true);
        }

        const requested = rootFolder.value.trim();

        // Prevent additional editing until this explicit selection
        // has been acknowledged by the main process.
        rootFolder.readOnly = true;

        pendingManualRootSave = Promise.resolve().then(async () => {
            try {
                const result = await window.copyTerminal.saveRootFolder(requested);

                if (!result.ok) throw new Error(result.error);

                rootFolder.value = result.path;
                rootFolder.dataset.rootSource = "saved";
                rootFolder.dataset.rootDirty = "false";

                rootFolder.dispatchEvent(new Event("copyterminal-root-changed"));
                setStatus("Root folder saved · temporary permission granted", "success");

                return true;
            } catch (error) {
                reportWorkspaceError("Root selection failed", error.message);

                return false;
            }
        }).finally(() => {
            pendingManualRootSave = null;
            rootFolder.readOnly = state.isRunning;
        });

        return pendingManualRootSave;
    }

    rootFolder.addEventListener("change", () => {
        void commitManualRoot();
    });

    rootFolder.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing) return;

        event.preventDefault();

        void commitManualRoot();
    });

    browseButton.addEventListener("click", async () => {
        if (pendingManualRootSave) await pendingManualRootSave;

        if (state.preparing || state.isRunning || state.viewBusy) return;

        try {
            const folder = await window.copyTerminal.chooseRootFolder();

            if (state.preparing || state.isRunning || state.viewBusy) return;

            if (folder) {
                const result = await window.copyTerminal.saveRootFolder(folder);
                if (!result.ok) throw new Error(result.error);

                if (state.preparing || state.isRunning || state.viewBusy) return;

                rootFolder.value = result.path;
                rootFolder.dataset.rootSource = "saved";
                rootFolder.dataset.rootDirty = "false";
                rootFolder.dispatchEvent(new Event("copyterminal-root-changed"));
                setStatus("Root folder saved", "success");
            }
        } catch (error) {
            reportWorkspaceError("Folder selection failed", error?.message ?? error);
        }
    });

    function captureProtocolPaste() {
        return {
            mode: state.mode,
            view: state.inputView,
            agent: window.LineEditor.capture(agentRawInput),
            hotfix: window.LineEditor.capture(hotfixInput),
            prefix: window.LineEditor.capture(inputPrefix),
            suffix: window.LineEditor.capture(inputSuffix),
            fragments: inputFragments.getRevision()
        };
    }

    function matchesProtocolPaste(captured) {
        return !state.isRunning && !state.preparing && !state.viewBusy &&
            state.mode === captured.mode &&
            state.inputView === captured.view &&
            inputFragments.getRevision() === captured.fragments &&
            window.LineEditor.matchesCapture(agentRawInput, captured.agent) &&
            window.LineEditor.matchesCapture(hotfixInput, captured.hotfix) &&
            window.LineEditor.matchesCapture(inputPrefix, captured.prefix) &&
            window.LineEditor.matchesCapture(inputSuffix, captured.suffix);
    }

    async function pasteProtocolSource(text, captured, options = {}) {
        const stillCurrent = () => matchesProtocolPaste(captured) &&
            (!options.matchesSelection || options.matchesSelection());

        const extracted = await window.copyTerminal.extractHotfixInput(text);

        if (!stillCurrent()) {
            setStatus("Workspace changed during clipboard extraction. Paste again.", "error");
            return true;
        }

        if (!extracted.ok) {
            reportWorkspaceError("Hotfix extraction failed", `${extracted.error}\r\n\r\nClipboard source was not applied.`);
            return true;
        }

        if (extracted.kind === "none") return false;

        const combined = extracted.kind === "combined";

        if (state.mode === "agent" && state.inputView !== "raw") {
            reportWorkspaceError("Paste rejected", "Return to Agent Raw before extracting a Hotfix document. Existing rendered edits were retained.");
            return true;
        }

        if (options.wholeDocument === false &&
            (combined || state.mode === "hotfix")) {
            reportWorkspaceError("Paste rejected", "Select the entire editor before pasting a complete protocol document.");
            return true;
        }

        if ((!combined && extracted.kind !== "standalone") ||
            typeof extracted.hotfixSource !== "string" ||
            (combined && (typeof extracted.agentSource !== "string" ||
                extracted.agentSource + extracted.hotfixSource !== text)) ||
            (!combined && extracted.hotfixSource !== text)) {
            throw new Error("Invalid Hotfix extraction response.");
        }

        if (combined) {
            const parts = getInputSource("agent");

            if (parts.prefix || parts.suffix) {
                reportWorkspaceError("Paste rejected", "Combined Hotfix paste requires empty Agent prefix and suffix. Preserve or move those fragments before retrying.");
                return true;
            }


            if (state.mode === "hotfix" && parts.raw &&
                parts.raw !== extracted.agentSource &&
                !window.confirm("Replace the existing Agent document with the Agent portion of this clipboard batch?")) {
                setStatus("Paste cancelled");
                return true;
            }
        }


        if (!stillCurrent()) {
            setStatus("Workspace changed during clipboard confirmation. Paste again.", "error");
            return true;
        }

        // Switching away from a rendered Agent view must synchronize its
        // outstanding edits successfully before replacing any document.
        if (!setMode("hotfix")) {
            reportWorkspaceError("Paste rejected", "Unable to select Hotfix mode. Existing documents were retained.");
            return true;
        }

        if (combined) {
            window.LineEditor.setValue(agentRawInput, extracted.agentSource);
            window.AgentUI.clear();
        }

        window.LineEditor.setValue(hotfixInput, extracted.hotfixSource);

        clearHistoryNavigation();
        refreshInputState();

        setStatus(combined
            ? "Agent and Hotfix documents extracted. Press Fix to apply the correction."
            : "Hotfix instructions pasted. Press Fix to apply the correction.",
            "success");

        return true;
    }

    function mayContainHotfixBoundary(text) {
        return /(?:^|[\r\n])[ \t]*\\?@hotfix-/i.test(text);
    }

    function handleNativeProtocolPaste(event) {
        const editor = event.currentTarget;

        if (event.defaultPrevented || !event.cancelable ||
            editor.readOnly || editor.disabled) return;

        if ((editor === agentRawInput &&
                (state.mode !== "agent" || state.inputView !== "raw")) ||
            (editor === hotfixInput && state.mode !== "hotfix")) return;

        const text = event.clipboardData?.getData("text/plain");

        // Leave ordinary clipboard insertion entirely to the native editor.
        if (typeof text !== "string" || !mayContainHotfixBoundary(text)) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        if (state.isRunning || state.preparing || state.viewBusy) return;

        const captured = captureProtocolPaste();
        const original = editor === agentRawInput ? captured.agent : captured.hotfix;
        const start = editor.selectionStart;
        const end = editor.selectionEnd;
        const direction = editor.selectionDirection;
        const view = editor.value;

        const matchesSelection = () => editor.selectionStart === start &&
            editor.selectionEnd === end &&
            editor.selectionDirection === direction;

        void (async () => {
            try {
                const handled = await pasteProtocolSource(text, captured, {
                    wholeDocument: start === 0 && end === view.length,
                    matchesSelection
                });

                if (handled) return;

                if (!matchesProtocolPaste(captured) || !matchesSelection()) {
                    setStatus("Editor changed during clipboard inspection. Paste again.", "error");
                    return;
                }

                // The authoritative parser found no protocol document.
                // Insert literal content at the original native selection.
                const insertedView = window.EditorSource.normalizeEditorText(text);
                const nextView = view.slice(0, start) + insertedView + view.slice(end);

                const nextSource = window.EditorSource.reconcileSource(
                    original.source, nextView, { start, end, insertedText: text }
                );

                const applied = window.LineEditor.applyExact(editor, nextSource, original);

                if (!applied.ok) throw new Error(applied.error || "Clipboard insertion rejected.");

                const caret = start + insertedView.length;
                editor.setSelectionRange(caret, caret);

                clearHistoryNavigation();
                refreshInputState();
                setStatus("Pasted", "success");
            } catch (error) {
                reportWorkspaceError("Paste failed", error?.message ?? error);
            }
        })();
    }

    // Capture before LineEditor records native paste metadata. Ordinary
    // pastes continue through LineEditor's existing paste/input handlers.
    agentRawInput.addEventListener("paste", handleNativeProtocolPaste, true);
    hotfixInput.addEventListener("paste", handleNativeProtocolPaste, true);

    pasteButton.addEventListener("click", async () => {
        if (state.viewBusy || state.preparing || state.isRunning) return;

        if (state.mode === "hotfix" && state.inputView !== "raw") {
            reportWorkspaceError("Paste rejected", "Return to Hotfix Raw before pasting. Existing rendered edits were retained.");
            return;
        }

        try {
            const initialMode = state.mode;
            const captured = initialMode === "shell" ? null : captureProtocolPaste();
            const text = await window.copyTerminal.readClipboard();

            if (state.preparing || state.isRunning || state.viewBusy) return;

            if (state.mode !== initialMode || (captured && !matchesProtocolPaste(captured))) {
                setStatus("Workspace changed while reading the clipboard. Paste again.", "error");
                return;
            }

            if (!text) {
                setStatus("Clipboard is empty");
                return;
            }

            if (captured && await pasteProtocolSource(text, captured)) return;

            if (captured && !matchesProtocolPaste(captured)) {
                setStatus("Workspace changed during clipboard inspection. Paste again.", "error");
                return;
            }

            if (state.mode === "hotfix") {
                window.LineEditor.setValue(hotfixInput, text);
                refreshInputState();
                setStatus("Pasted into Hotfix", "success");
                return;
            }

            if (state.mode === "shell") {
                window.LineEditor.setValue(shellInput, text);
                refreshInputState();
                setStatus("Pasted", "success");
                return;
            }

            window.LineEditor.setValue(agentRawInput, text);
            window.AgentUI.clear();
            showInputView("raw");
            setStatus("Pasted into Agent raw input", "success");
        } catch (error) {
            reportWorkspaceError("Paste failed", error?.message ?? error);
        }
    });

    function validatePreparedRun({ mode, source, cwd }, phase) {
        if (state.mode !== mode) {
            setStatus(`Execution mode changed during ${phase}; press Run again.`, "error");
            return false;
        }

        if (rootFolder.value.trim() !== cwd) {
            setStatus(`Root folder changed during ${phase}; press Run again.`, "error");
            return false;
        }

        const currentParts = mode === "agent" ? getEffectiveAgentParts() : getInputSource(mode);

        if (combineParts(currentParts) !== source) {
            setStatus(`Input changed during ${phase}; press Run again.`, "error");
            return false;
        }

        return true;
    }

    async function confirmDuplicateExecution({ mode, source, cwd, hotfixTargetSource = null }) {
        const matches = window.RunHistory.findDuplicates({ mode, source, hotfixTargetSource });

        if (!matches.length) return true;

        try {
            window.WorkspaceLayout.revealHistory();
            window.RunHistory.setDuplicateHighlights(matches.map(match => match.id));
            window.RunHistory.scrollToDuplicate(matches[0].id);

            return await window.DuplicateExecutionDialog.confirm({ mode, cwd, matches });
        } finally {
            window.RunHistory.setDuplicateHighlights([]);
        }
    }

    async function validateHotfixProposal(source) {
        try {
            const result = window.LiveDiagnostics.normalizeResult(
                await window.copyTerminal.diagnoseAgent(source), source.length
            );

            if (!result.ok) {
                return { status: "unavailable", error: result.error };
            }

            const errors = result.diagnostics.filter(item => item.severity === "error").length;
            const warnings = result.diagnostics.length - errors;
            const invalidated = window.AgentProtocol.findInvalidation(source) !== null;

            return {
                status: invalidated || errors ? "invalid"
                    : warnings || result.omitted ? "warnings" : "valid",
                errors, warnings, invalidated,
                omitted: result.omitted,
                diagnostics: result.diagnostics
            };
        } catch (error) {
            return {
                status: "unavailable",
                error: error?.message ?? String(error)
            };
        }
    }

    function formatHotfixValidation(validation) {
        if (!validation) return [];

        const lines = [`Agent validation: ${validation.status}`];

        if (validation.status === "unavailable") {
            lines.push(`Validation unavailable: ${String(validation.error).slice(0, 1000)}`);
            return lines;
        }

        lines.push(`Agent syntax errors: ${validation.errors}`);
        lines.push(`Agent syntax warnings: ${validation.warnings}`);
        lines.push(`Agent invalidated: ${validation.invalidated ? "yes" : "no"}`);

        for (const diagnostic of validation.diagnostics.slice(0, 10)) {
            const message = diagnostic.message.replace(/\r\n|\r|\n/g, " ").slice(0, 1000);

            lines.push(
                `  ${diagnostic.severity}: ${message} (source offsets ${diagnostic.start}-${diagnostic.end})`
            );
        }

        const remaining = Math.max(0, validation.diagnostics.length - 10) + validation.omitted;

        if (remaining) lines.push(`Additional diagnostics: ${remaining}`);

        return lines;
    }

    async function awaitHotfixValidation(run, source) {
        let timer = null;

        const cancelled = new Promise(resolve => {
            run.cancelValidation = () => resolve(null);
        });

        const deadline = new Promise(resolve => {
            timer = setTimeout(() => resolve({
                status: "unavailable",
                error: "Agent validation exceeded its 5000 ms deadline."
            }), 5000);
        });

        try {
            return await Promise.race([
                validateHotfixProposal(source),
                cancelled,
                deadline
            ]);
        } finally {
            clearTimeout(timer);
            run.cancelValidation = null;
        }
    }

    async function finishHotfix(result) {
        const run = activeHotfix;

        if (!run || run.finishing) return;

        run.finishing = true;

        // Validate the exact candidate before the synchronous publication
        // point. Syntax diagnostics are advisory, not publication guards.
        let validation = null;

        if (!state.stopRequested && result.cancelled !== true &&
            result.ok && result.code === 0 &&
            result.changed === true &&
            typeof result.proposedSource === "string" &&
            hotfixPublication.matchesCapture(run.target)) {
            setStatus("Validating Agent correction...", "running");
            validation = await awaitHotfixValidation(run, result.proposedSource);
        }

        activeHotfix = null;

        // Cancellation and target identity are checked again after the
        // asynchronous diagnostic request, before any editor modification.
        const stopped = state.stopRequested || result.cancelled === true;
        let publication = {
            executionOk: result.ok === true,
            status: "not-applied",
            changed: false
        };

        try {
            if (stopped) {
                publication.error = "Hotfix stopped. Agent document was not modified.";
            } else if (!result.ok || result.code !== 0) {
                publication.error = result.error || "Hotfix execution failed.";
            } else if (!hotfixPublication.matchesCapture(run.target)) {
                publication.status = "rejected";
                publication.error = "Agent document changed during Hotfix. Document was not modified.";
            } else if (result.changed === false && !Object.hasOwn(result, "proposedSource")) {
                publication.status = "unchanged";
            } else if (result.changed === true && typeof result.proposedSource === "string") {
                const applied = hotfixPublication.publish(run.target, result.proposedSource);

                if (applied.ok && applied.changed) {
                    publication.status = "applied";
                    publication.changed = true;
                    publication.agentValidation = validation;
                } else {
                    publication.status = "rejected";
                    publication.error = applied.error || "Invalid unchanged correction proposal.";
                }
            } else {
                publication.status = "rejected";
                publication.error = "Invalid Hotfix proposal response.";
            }
        } catch (error) {
            publication.status = "publication-error";
            publication.error = `Unable to complete publication: ${error.message}. Inspect the Agent document.`;
        }

        const success = publication.status === "applied" ||
            publication.status === "unchanged";

        const message = publication.status === "applied"
            ? "Agent document corrected. Nothing was executed."
            : publication.status === "unchanged"
                ? "Hotfix completed. Agent document unchanged."
                : publication.error || "Hotfix failed.";

        const validationMessage = publication.agentValidation?.status === "invalid"
            ? " Agent document still contains errors or is invalidated."
            : publication.agentValidation?.status === "warnings"
                ? " Agent validation reported warnings."
                : publication.agentValidation?.status === "unavailable"
                    ? " Agent validation unavailable."
                    : "";

        appendStructuralOutput([
            "",
            "========== HOTFIX PUBLICATION ==========",
            `Execution: ${publication.executionOk ? "successful" : "unsuccessful"}`,
            `Publication: ${publication.status}`,
            ...formatHotfixValidation(publication.agentValidation),
            message,
            ""
        ].join("\r\n"));

        finishRunOutput();

        window.RunHistory.finish({
            code: stopped ? null : success ? 0 : 1,
            signal: stopped ? "stopped" : result.signal ?? null,
            hotfixPublication: publication
        });

        state.stopRequested = false;
        setRunning(false);

        if (success) {
            // History already owns the executed instruction snapshot.
            // Leave rendered mode before clearing so mode switching
            // cannot serialize the completed instructions back into Raw.
            showInputView("raw");
            window.AgentUI.clear();
            window.LineEditor.setValue(hotfixInput, "");
            setMode("agent");
        }

        setStatus(message + validationMessage, stopped ? "" : success ? "success" : "error");
    }

    async function startHotfix() {
        if (state.mode !== "hotfix" || state.isRunning || state.preparing ||
            state.viewBusy || fileOperation || activeHotfix) return;

        let instructions, target, parsed;
        let inputSource, outputSource;
        let executionSource;
        const initialView = state.inputView;

        state.preparing = true;
        refreshRunControls();

        try {
            // Capture both physical Raw source and effective rendered
            // instructions. Do not mutate either document during parsing.
            instructions = window.LineEditor.capture(hotfixInput);
            inputSource = getEffectiveProtocolParts("hotfix");
            executionSource = combineParts(inputSource);
            target = hotfixPublication.capture();

            if (!executionSource.trim()) {
                setStatus("Hotfix instructions are empty", "error");
                return;
            }

            parsed = await window.copyTerminal.parseHotfixInput(executionSource);

            if (!await confirmDuplicateExecution({
                mode: "hotfix",
                source: executionSource,
                cwd: null,
                hotfixTargetSource: target.source
            })) {
                setStatus("Duplicate Hotfix cancelled");
                return;
            }

            if (state.mode !== "hotfix" ||
                state.inputView !== initialView ||
                !window.LineEditor.matchesCapture(hotfixInput, instructions) ||
                !hotfixPublication.matchesCapture(target) ||
                combineParts(getEffectiveProtocolParts("hotfix")) !== executionSource) {
                setStatus("Hotfix instructions or Agent document changed. Press Fix again.", "error");
                return;
            }

            if (initialView !== "raw") {
                if (parsed.ok) {
                    // Rebase existing forms to the exact approved source.
                    // Unchanged module editors can retain their identity.
                    window.AgentUI.rebaseModules(parsed.modules, initialView);
                    applySourceParts(inputSource, "hotfix");
                } else {
                    // A serializable but malformed instruction document
                    // must remain available for correction in Raw.
                    syncRenderedInput();
                }
            }

            instructions = window.LineEditor.capture(hotfixInput);

            if (instructions.source !== executionSource ||
                combineParts(getEffectiveProtocolParts("hotfix")) !== executionSource ||
                !hotfixPublication.matchesCapture(target)) {
                setStatus("Hotfix source changed during synchronization. Press Fix again.", "error");
                return;
            }

            inputSource = getInputSource("hotfix");
            outputSource = getOutputSource("hotfix");
        } catch (error) {
            reportWorkspaceError("Unable to prepare Hotfix", error.message);
            return;
        } finally {
            state.preparing = false;
            refreshRunControls();
        }

        // Invalid instructions also receive their own execution record
        // and copyable backend diagnostics. The restricted backend
        // independently rejects malformed instructions before dispatch.
        activeHotfix = { target, instructions };

        state.stopRequested = false;
        setRunning(true);

        state.rawOutput = "";
        state.processedOutput = "";
        state.shellRun = null;

        window.OutputModel.resetMetadata(state);
        renderOutput();
        clearHistoryNavigation();

        state.displayedHistoryId = window.RunHistory.start({
            mode: "hotfix",
            input: parsed.ok ? parsed.modules : instructions.source,
            inputSource,
            effectiveSource: instructions.source,
            hotfixTargetSource: target.source,
            outputSource,
            outputView: state.outputView,
            inputView: state.inputView,
            selectedModule: state.inputView !== "raw"
                ? window.AgentUI.getSelection() : null,
            cwd: null
        });

        state.runOutputSuffix = outputSource.suffix;
        appendOutput(outputSource.prefix);

        setStatus("Applying Hotfix...", "running");

        try {
            const accepted = await window.copyTerminal.startHotfix(
                instructions.source, target.source
            );

            if (!accepted.ok && activeHotfix?.target === target) {
                finishHotfix({
                    ok: false,
                    code: 1,
                    error: accepted.error,
                    signal: "start-failed"
                });
            }
        } catch (error) {
            if (activeHotfix?.target === target) {
                finishHotfix({
                    ok: false,
                    code: 1,
                    error: error.message,
                    signal: "start-error"
                });
            }
        }
    }

    runButton.addEventListener("click", async () => {
        if (state.mode === "hotfix") {
            await startHotfix();
            return;
        }
        if (pendingManualRootSave && !(await pendingManualRootSave)) return;

        if (state.isRunning || state.preparing || state.viewBusy || state.invalidated) return;

        let cwd = rootFolder.value.trim();
        const mode = state.mode;
        const nativeInteraction = window.InteractiveProcess.isEnabled();
        const focusBeforeRun = document.activeElement;
        let payload, historyInput, inputSource, outputSource, appInfo;
        let preparationId, registryWarning;
        let confirmationShown = false;

        state.preparing = true;
        refreshRunControls();

        try {
            inputSource = mode === "agent" ? getEffectiveAgentParts() : getInputSource(mode);
            outputSource = getOutputSource(mode);
            const source = combineParts(inputSource);

            if (!source.trim()) {
                setStatus("Input is empty", "error");
                return;
            }

            payload = source;
            historyInput = source;

            if (mode === "agent") {
                const parsed = await window.copyTerminal.prepareAgentInput(source);

                if (!validatePreparedRun({ mode, source, cwd }, "parsing")) return;

                if (!parsed.ok) {
                    const wasRendered = state.inputView !== "raw";

                    showInputView("raw");

                    if (wasRendered) applySourceParts(inputSource, "agent");

                    reportAgentParseError(parsed, source, "Run");
                    return;
                }

                historyInput = parsed.modules;
                preparationId = parsed.preparationId;
                registryWarning = parsed.registryWarning;

                if (typeof preparationId !== "string" || !preparationId) {
                    throw new Error("Agent preparation did not return an execution ticket.");
                }

                if (!confirmHistoricalToolVersions(historyInput)) {
                    setStatus("Historical tool version change cancelled");
                    return;
                }

                if (!validatePreparedRun({ mode, source, cwd }, "tool version confirmation")) return;
            }

            confirmationShown = window.RunHistory.findDuplicates({ mode, source }).length > 0;

            if (confirmationShown) {
                if (!await confirmDuplicateExecution({ mode, source, cwd })) {
                    setStatus("Duplicate execution cancelled");
                    return;
                }

                if (!validatePreparedRun({ mode, source, cwd }, "confirmation")) return;
            }

            // Resolve asynchronous preparation dependencies before making
            // any execution history or clearing the previous output.
            appInfo = await appInfoPromise;

            // Retry discovery if the runtime was unavailable at startup.
            // Successful runtime information remains cached.
            if (appInfo.runtime?.ok === false) {
                appInfo = await window.copyTerminal.getAppInfo();
            }

            if (!validatePreparedRun({ mode, source, cwd }, "preparation")) return;

            if (rootFolder.dataset.rootDirty === "true") {
                const rootResult = await window.copyTerminal.saveRootFolder(cwd);

                if (!rootResult.ok) throw new Error(rootResult.error);

                if (!validatePreparedRun({ mode, source, cwd }, "root saving")) return;

                rootFolder.value = rootResult.path;
                cwd = rootResult.path;
                rootFolder.dataset.rootSource = "saved";
                rootFolder.dataset.rootDirty = "false";

                rootFolder.dispatchEvent(new Event("copyterminal-root-changed"));
            }

            // Capture the current fragment arrangement. The combined
            // execution source must still equal the approved snapshot.
            inputSource = mode === "agent" ? getEffectiveAgentParts() : getInputSource(mode);

            if (mode === "agent" && state.inputView !== "raw") {
                window.AgentUI.rebaseModules(historyInput, state.inputView);
                applySourceParts(inputSource, "agent");
            }

            if (!validatePreparedRun({ mode, source, cwd }, "preparation")) return;

        } catch (error) {
            reportWorkspaceError("Unable to prepare run", error.message);
            return;
        } finally {
            state.preparing = false;
            refreshInvalidation();

            if (confirmationShown) {
                const target = focusBeforeRun?.isConnected
                    && focusBeforeRun !== document.body
                    && !focusBeforeRun.disabled
                    ? focusBeforeRun : runButton;

                if (!target.disabled) target.focus({ preventScroll: true });
            }
        }

        window.InteractiveProcess.beginRun(nativeInteraction);
        setRunning(true);

        state.rawOutput = "";
        state.processedOutput = "";
        window.OutputModel.resetMetadata(state);
        renderOutput();
        clearHistoryNavigation();

        state.displayedHistoryId = window.RunHistory.start({
            mode, input: historyInput, inputSource, outputSource,
            runtimeProfile: nativeProfile,
            effectiveSource: payload, cwd,
            outputView: state.outputView,
            inputView: state.inputView,
            selectedModule: mode === "agent" && state.inputView !== "raw"
                ? window.AgentUI.getSelection() : null
        });

        state.runOutputSuffix = outputSource.suffix;
        appendOutput(outputSource.prefix);
        if (registryWarning) appendStructuralOutput(`[Registry warning] ${registryWarning}\r\n`);
        state.shellRun = null;

        if (state.mode === "shell") {
            const startedAt = Date.now();
            const workingDirectory = cwd || "(default home directory)";
            state.shellRun = { startedAt, outputChars: 0 };

            appendStructuralOutput([
                "========== RUN PREFIX ==========",
                `Mode: ${appInfo.runtime?.workspaceLabel ?? "Shell"}`,
                `app-version: ${appInfo.version}`,
                `app-process-started: ${appInfo.startedAt}`,
                ...window.RuntimeMetadata.formatRuntimeMetadata(appInfo.runtime),
                ...(nativeInteraction ? ["execution-transport: native-interactive"] : []),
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
            const result = await window.copyTerminal.start(mode, payload, cwd, nativeInteraction, preparationId);

            if (!result.ok) {
                appendStructuralOutput(`[Error] ${result.error}\r\n`);
                finishShellRun({ code: null, signal: "start-failed" });
                finishRunOutput();
                window.RunHistory.finish({ code: null, signal: "start-failed" });
                setRunning(false);
                setStatus("Ready", "error");
            } else if (mode === "agent") {
                historicalAgentBindings = new Map(historyInput.filter(module => module.dynamicTool === true).map(module => [module.type, module.dynamicBinding ?? null]));
            }
        } catch (error) {
            appendStructuralOutput(`[Error] ${error.message}\r\n`);
            finishShellRun({ code: null, signal: "start-error" });
            finishRunOutput();
            window.RunHistory.finish({ code: null, signal: "start-error" });
            setRunning(false);
            setStatus("Failed", "error");
        }
    });

    async function requestStop(interactionId = null) {
        if (!state.isRunning || state.stopRequested) {
            return { ok: false, error: "No stoppable execution is available." };
        }

        const historyId = state.displayedHistoryId;
        const hotfixRun = state.mode === "hotfix" ? activeHotfix : null;

        state.stopRequested = true;
        setStatus("Stopping...", "running");

        // The backend has already returned its proposal. Cancellation now
        // belongs to the renderer, not to the settled execution worker.
        if (hotfixRun?.finishing) {
            hotfixRun.cancelValidation?.();
            return { ok: true };
        }

        try {
            const result = interactionId
                ? await window.copyTerminal.stopInteraction(interactionId)
                : await window.copyTerminal.stop();

            if (state.isRunning && state.displayedHistoryId === historyId && !result.ok) {
                if (hotfixRun && activeHotfix === hotfixRun) {
                    // A worker can settle before its exit event reaches us.
                    // Never revoke the user's intent to discard its proposal.
                    hotfixRun.cancelValidation?.();
                    setStatus("Stopping Hotfix; publication cancelled.", "running");
                } else {
                    state.stopRequested = false;
                    setStatus(result.error || "Stop failed", "error");
                }
            }

            return result;
        } catch (error) {
            if (state.isRunning && state.displayedHistoryId === historyId) {
                if (hotfixRun && activeHotfix === hotfixRun) {
                    hotfixRun.cancelValidation?.();
                    setStatus("Stopping Hotfix; publication cancelled.", "running");
                } else {
                    state.stopRequested = false;
                    setStatus(`Stop failed: ${error.message}`, "error");
                }
            }

            return { ok: false, error: error.message };
        }
    }

    stopButton.addEventListener("click", () => void requestStop());
    window.InteractiveProcess.setStopHandler(requestStop);

    function getDisplayedFileRegistration() {
        if (state.isRunning || state.displayedHistoryId === null) return null;

        return window.RunHistory.getFileRegistration(state.displayedHistoryId);
    }

    function getDisplayedReminderSelection() {
        if (state.isRunning || state.displayedHistoryId === null) return null;
        return window.RunHistory.getReminderSelection(state.displayedHistoryId, state.rawOutput, state.processedOutput);
    }

    function getDisplayedReminderTarget() {
        if (state.preparing || state.viewBusy || fileOperation) return null;
        const selection = getDisplayedReminderSelection();
        return selection?.report.entries.length ? { id: state.displayedHistoryId, ...selection } : null;
    }

    function refreshReminderControl() {
        const button = $("reminderViewerButton");
        const selection = getDisplayedReminderSelection();
        const total = selection?.report.entries.length ?? 0;
        const included = total - (selection?.excludedIds.length ?? 0);
        button.hidden = total === 0;
        button.disabled = !getDisplayedReminderTarget();
        button.textContent = total === included ? `Reminders (${total})` : `Reminders (${included}/${total})`;
        button.title = "View contextual reminders and choose which ones Copy includes.";
    }

    function getDisplayedSkillAttachments() {
        if (state.isRunning || state.displayedHistoryId === null) return null;
        return window.RunHistory.getSkillAttachments(state.displayedHistoryId, state.rawOutput, state.processedOutput);
    }

    function getDisplayedSkillTarget() {
        if (state.preparing || state.viewBusy || fileOperation) return null;
        const attachments = getDisplayedSkillAttachments();
        return attachments === null ? null : { id: state.displayedHistoryId, attachments };
    }

    function refreshSkillControl() {
        refreshReminderControl();
        const button = $("skillAttachmentsButton");
        const target = getDisplayedSkillTarget();
        const count = getDisplayedSkillAttachments()?.length ?? 0;
        button.disabled = !target;
        button.textContent = count ? `Skills (${count})` : "Skills";
        button.title = target ? "Browse, preview and attach skills to this output. Copy includes attached context."
            : "Complete an execution to attach skills.";
    }

    function refreshFileCopy() {
        refreshSkillControl();
        const registration = getDisplayedFileRegistration();
        const unavailable = Boolean(fileOperation) || !registration;

        copyFileButton.disabled = unavailable;
        showFileButton.disabled = unavailable;

        if (!registration) {
            const message = "No registered file in the displayed execution.";

            copyFileButton.textContent = "Copy file";
            copyFileButton.title = message;
            copyFileButton.setAttribute("aria-label", "Copy registered file");
            delete copyFileButton.dataset.state;

            showFileButton.textContent = "Show file";
            showFileButton.title = message;
            showFileButton.setAttribute("aria-label", "Show registered file");
            return;
        }

        const copying = fileOperation === "copy";
        const showing = fileOperation === "show";

        copyFileButton.dataset.state = copying ? "copying" : "ready";
        copyFileButton.textContent = copying ? "Copying file..." : "Copy file";

        const details = [
            registration.name,
            registration.path,
            `${registration.size.toLocaleString()} bytes`
        ];

        copyFileButton.title = [
            ...details,
            "Validate and copy the native file reference. Then paste into the receiving application."
        ].join("\n");

        copyFileButton.setAttribute("aria-label", copying
            ? `Copying ${registration.name}`
            : `Copy file ${registration.name}`);

        showFileButton.textContent = showing ? "Showing file..." : "Show file";

        showFileButton.title = [
            ...details,
            "Reveal the registered file in the native file manager for drag-and-drop."
        ].join("\n");

        showFileButton.setAttribute("aria-label", showing
            ? `Showing ${registration.name}`
            : `Show file ${registration.name}`);
    }

    async function performRegisteredFileOperation(action) {
        if (fileOperation || state.isRunning || state.preparing || state.viewBusy) return;

        const registration = getDisplayedFileRegistration();

        if (!registration) return;

        const historyId = state.displayedHistoryId;
        const copying = action === "copy";
        const label = copying ? "Copy file" : "Show file";

        function isStillDisplayed() {
            return state.displayedHistoryId === historyId
                && getDisplayedFileRegistration()?.id === registration.id;
        }

        fileOperation = action;
        refreshRunControls();
        refreshFileCopy();

        setStatus(`Validating and ${copying ? "copying" : "revealing"} ${registration.name}...`, "running");

        try {
            const result = copying
                ? await window.copyTerminal.copyFile(registration.id)
                : await window.copyTerminal.showFile(registration.id);

            if (!result?.ok) {
                throw new Error(result?.error || `${label} operation failed.`);
            }

            if (isStillDisplayed()) {
                setStatus(copying
                    ? `File copied · ${registration.name} · Paste with Ctrl+V`
                    : `File reveal requested · ${registration.name}`, "success");
            }
        } catch (error) {
            if (isStillDisplayed()) {
                setStatus(`${label} failed: ${error.message}`, "error");
            }
        } finally {
            fileOperation = null;
            refreshRunControls();
            refreshFileCopy();
        }
    }

    copyFileButton.addEventListener("click", () => void performRegisteredFileOperation("copy"));
    showFileButton.addEventListener("click", () => void performRegisteredFileOperation("show"));

    refreshFileCopy();

    const guidePromptButton = $("guidePromptButton");

    guidePromptButton.addEventListener("click", async () => {
        if (guidePromptButton.disabled) return;

        guidePromptButton.disabled = true;

        try {
            const result = await window.copyTerminal.copyGuidePrompt();

            if (result?.ok !== true) {
                throw new Error(result?.error || "Clipboard copy did not report success.");
            }

            setStatus("Guide prompt copied to clipboard", "success");
        } catch (error) {
            setStatus(`Guide prompt copy failed: ${error.message}`, "error");
        } finally {
            guidePromptButton.disabled = false;
        }
    });

    const skillBrowser = window.SkillBrowser.createSkillBrowser(document, window.copyTerminal, {
        model: window.SkillAttachments,
        getTarget: getDisplayedSkillTarget,
        setAttachments(targetId, attachments) {
            if (getDisplayedSkillTarget()?.id !== targetId || !window.RunHistory.setSkillAttachments(
                targetId, state.rawOutput, state.processedOutput, attachments)) {
                throw new Error("The displayed execution changed. Reopen Skills.");
            }
            refreshSkillControl();
        }
    });
    $("skillAttachmentsButton").addEventListener("click", () => {
        if (!skillBrowser.open()) setStatus("Skills are unavailable or another retrieval is finishing.", "error");
    });
    $("reminderViewerButton").addEventListener("click", () => {
        const target = getDisplayedReminderTarget();
        if (!target) return;

        window.ReminderViewer.open(document, target, {
            getTarget: getDisplayedReminderTarget,
            setIncluded(id, included) {
                const current = getDisplayedReminderTarget();
                if (current?.id !== target.id || current.report !== target.report) return false;
                const changed = window.RunHistory.setReminderIncluded(
                    target.id, state.rawOutput, state.processedOutput, id, included);
                if (changed) refreshReminderControl();
                return changed;
            }
        });
    });
    refreshSkillControl();

    copyButton.addEventListener("click", async () => {
        const transcript = state.outputView === "raw" ? state.rawOutput : state.processedOutput;
        const attachments = getDisplayedSkillAttachments() ?? [];
        const selection = getDisplayedReminderSelection();
        const reminders = selection ? window.ReminderContext.select(selection.report, selection.excludedIds) : null;
        const text = window.ReminderContext.composeCopy(window.SkillAttachments.composeCopy(transcript, attachments), reminders);

        if (!text) {
            setStatus("Output is empty");
            return;
        }

        try {
            const result = await window.copyTerminal.copy(text);
            if (result?.ok === false) throw new Error(result.error || "Clipboard copy failed.");
            const message = reminders?.entries.length
                ? (attachments.length ? "Output, attached skills and contextual reminders copied"
                    : "Output and contextual reminders copied")
                : (attachments.length ? "Output and attached skills copied" : "Output copied");
            setStatus(message, "success");
        } catch {
            setStatus("Copy failed", "error");
        }
    });

    clearButton.addEventListener("click", () => {
        if (state.viewBusy || state.preparing || state.isRunning) return;
        applySourceParts({ prefix: "", raw: "", suffix: "" });

        const emptyPair = { prefix: "", suffix: "" };

        if (state.mode === "hotfix") {
            hotfixOutputFragments = { ...emptyPair };
        } else {
            outputFragments.set(state.mode, emptyPair);
        }

        writePair(emptyPair, beforeOutput, afterOutput);
        state.displayedHistoryId = null;
        refreshFileCopy();
        clearHistoryNavigation();

        state.rawOutput = "";
        state.processedOutput = "";
        window.OutputModel.resetMetadata(state);
        if (usesRenderedProtocol()) window.AgentUI.clear();
        showInputView("raw");
        renderOutput();
        ensureLineEditorRefresh(inputPrefix, shellInput, agentRawInput, hotfixInput, inputSuffix, beforeOutput, afterOutput, output);
        setStatus("Current mode input and output cleared");
    });





    async function initializeMenuSettings() {
        const header = document.querySelector(".app-header");
        const footer = document.querySelector(".app-footer");
        const workspace = $("workspace");

        header.inert = true;
        footer.inert = true;
        workspace.inert = true;

        try {
            const result = await window.copyTerminal.loadMenuSettings();

            if (!result.ok) throw new Error(result.error);

            const settings = window.MenuSettings.normalize(result.settings);

            focusDimming.value = settings.focusDimming;
            focusGrayscale.value = settings.focusGrayscale;

            for (const key of replacementKeys) {
                setReplacementSetting(key, settings[key]);
            }

            inputFragments.setShared(state.mode, settings.shareInputFragments);
            outputFragments.setShared(state.mode, settings.shareOutputFragments);

            loadActiveFragments();
            refreshSharingControls();
            updateFocusAppearance();
            updateReplacementAppearance();
            refreshInputState();

            menuSettingsLoaded = true;
            setMenuSettingsStatus("Settings loaded", "success");
        } catch (error) {
            setMenuSettingsStatus(`Settings load failed: ${error.message}`, "error");
        } finally {
            header.inert = false;
            footer.inert = false;
            workspace.inert = false;
        }
    }

    function canReplaceWorkspaceFind() {
        return !state.isRunning && !state.preparing && !state.viewBusy &&
            !fileOperation && !$("workspace").inert &&
            !document.querySelector(".app-header").inert &&
            !document.querySelector("dialog[open]");
    }

    function getWorkspaceFindOutputFragment(kind) {
        if (kind !== "output-prefix" && kind !== "output-suffix") return null;

        const region = kind === "output-prefix" ? "prefix" : "suffix";
        const editor = region === "prefix" ? beforeOutput : afterOutput;

        return {
            region, editor,
            id: `${kind}:${state.mode}:${state.displayedHistoryId ?? "current"}`,
            readParts() {
                return {
                    prefix: "",
                    raw: window.LineEditor.getValue(editor),
                    suffix: ""
                };
            }
        };
    }

    function publishWorkspaceReplacement(searchState, plan) {
        const failure = error => ({ ok: false, changed: false, error });

        if (!canReplaceWorkspaceFind()) {
            return failure("Workspace is busy. Document was not modified.");
        }

        const fragment = getWorkspaceFindOutputFragment(searchState.kind);
        const input = searchState.kind === "input";

        if ((!input && !fragment) ||
            searchState.targetId !== (fragment?.id ?? `input:${state.mode}`) ||
            !plan.ok || !plan.changed ||
            !["prefix", "raw", "suffix"].includes(plan.region) ||
            (fragment && plan.region !== "raw")) {
            return failure("Invalid replacement target.");
        }

        const mode = state.mode;
        const original = searchState.result.parts;
        const region = plan.region;

        const matchesParts = parts => ["prefix", "raw", "suffix"].every(
            key => parts[key] === original[key]
        );

        const currentParts = fragment
            ? fragment.readParts()
            : getEffectiveProtocolParts();

        if (!matchesParts(currentParts)) {
            return failure("Document changed since the search. Document was not modified.");
        }

        if (input && mode === "hotfix" && region !== "raw") {
            return failure("Hotfix instructions do not have input fragments.");
        }

        if (plan.originalRegionSource !== original[region] ||
            plan.originalSource !== searchState.result.source) {
            return failure("Replacement proposal does not match the current document.");
        }

        // Preflight the existing canonical history limit before changing
        // a rendered view or synchronizing unsaved form edits.
        const normalize = window.EditorSource.normalizeEditorText;
        const requiredChars = plan.originalRegionSource.length +
            normalize(plan.originalRegionSource).length +
            plan.proposedRegionSource.length +
            normalize(plan.proposedRegionSource).length;

        if (requiredChars > window.EditorState.HISTORY_LIMITS.maxChars) {
            return failure("Replacement exceeds the editor undo retention budget. Document was not modified.");
        }

        const editor = fragment?.editor ?? getInputEditors(mode)[region];

        if (!editor || editor.disabled || editor.readOnly) {
            return failure("The selected document region is not editable.");
        }

        // Serialization failures must propagate without offering to
        // discard unsaved rendered edits.
        if (input && usesRenderedProtocol() && state.inputView !== "raw") {
            syncRenderedInput();
        }

        if (!canReplaceWorkspaceFind() || state.mode !== mode ||
            (input && state.inputView !== "raw") ||
            (fragment && getWorkspaceFindOutputFragment(searchState.kind)?.id !== fragment.id) ||
            !matchesParts(fragment ? fragment.readParts() : getInputSource(mode))) {
            return failure("Document changed during replacement preparation.");
        }

        const capture = window.LineEditor.capture(editor);

        if (capture.source !== plan.originalRegionSource ||
            !window.LineEditor.matchesCapture(editor, capture)) {
            return failure("The editor revision is no longer available for replacement.");
        }

        // There is no await between the final revision check and publication.
        // The existing editor mechanism records one exact undo operation.
        const applied = window.LineEditor.applyExact(
            editor, plan.proposedRegionSource, capture
        );

        if (!applied.ok || !applied.changed) {
            return failure(applied.error || "Replacement was not applied.");
        }

        let shared = false;

        if (fragment) {
            // Output fragments belong to the editable workspace, not to
            // the immutable stored execution or its registered file.
            const pair = readPair(beforeOutput, afterOutput);

            if (mode === "hotfix") {
                hotfixOutputFragments = pair;
            } else {
                outputFragments.set(mode, pair);
                shared = outputFragments.isShared();
            }

            window.WorkspaceLayout.revealOutputRegion(fragment.region);
            refreshEditedOutputFragment();
        } else {
            shared = region !== "raw" && inputFragments.isShared();

            if (region !== "raw") {
                inputFragments.set(mode, {
                    prefix: plan.parts.prefix,
                    suffix: plan.parts.suffix
                });
            }

            window.WorkspaceLayout.revealInputRegion(region);
            refreshInputState();
        }

        window.WorkspaceFindDecoration.clearAll();
        clearHistoryNavigation();

        return { ok: true, changed: true, editor, shared };
    }

    function presentWorkspaceFind(searchState, { reveal = false, explicit = false } = {}) {
        const decoration = window.WorkspaceFindDecoration;

        if (!searchState?.match) {
            decoration.clearAll();
            return "";
        }

        const limit = decoration.MAX_DECORATED_MATCHES;
        const indices = Array.from({
            length: Math.min(searchState.count, limit)
        }, (_, index) => index);

        if (searchState.index >= limit) indices.push(searchState.index);

        const limited = searchState.count > limit;
        const groups = new Map();

        function add(editor, range, current) {
            if (!groups.has(editor)) groups.set(editor, []);

            groups.get(editor).push({
                start: range.start,
                end: range.end,
                current
            });
        }

        if (searchState.kind === "output") {
            const identity = `output:${state.outputView}:${state.displayedHistoryId ?? "current"}`;

            if (searchState.targetId !== identity ||
                searchState.search.source !== output.value) {
                decoration.clearAll();
                return "Output changed. Search is refreshing.";
            }

            if (reveal) {
                clearHistoryNavigation();
                window.WorkspaceLayout.revealPanel("outputPanel");
            }

            for (const index of indices) {
                add(output, searchState.search.matches[index], index === searchState.index);
            }
        } else if (searchState.kind === "output-prefix" ||
            searchState.kind === "output-suffix") {
            const fragment = getWorkspaceFindOutputFragment(searchState.kind);

            if (!fragment || searchState.targetId !== fragment.id ||
                fragment.readParts().raw !== searchState.result.parts.raw ||
                fragment.editor.value !== searchState.search.source) {
                decoration.clearAll();
                return "Output fragment changed. Search is refreshing.";
            }

            if (reveal) {
                clearHistoryNavigation();
                window.WorkspaceLayout.revealOutputRegion(fragment.region);
            }

            // Each editable output fragment is searched as an isolated
            // document. Its normalized ranges are native editor offsets.
            for (const index of indices) {
                add(fragment.editor, searchState.search.matches[index],
                    index === searchState.index);
            }
        } else {
            if (searchState.targetId !== `input:${state.mode}`) {
                decoration.clearAll();
                return "Input mode changed. Search is refreshing.";
            }

            const snapshot = searchState.result;

            const matchesParts = parts => ["prefix", "raw", "suffix"].every(
                key => parts[key] === snapshot.parts[key]
            );

            if (!matchesParts(getEffectiveProtocolParts())) {
                decoration.clearAll();
                return "Input changed. Search is refreshing.";
            }

            if (usesRenderedProtocol() && state.inputView !== "raw") {
                decoration.clearAll();

                if (!explicit) {
                    return "Navigate to reveal the canonical match in Raw.";
                }

                if (state.isRunning || state.preparing || state.viewBusy) {
                    return "Cannot reveal Raw while the input is locked.";
                }

                // Do not call setInputView("raw"), which can offer to
                // discard unsynchronized edits after a serialization error.
                // Search navigation must never discard those edits.
                syncRenderedInput();

                if (!matchesParts(getInputSource())) {
                    return "Canonical input changed during navigation. Search again.";
                }
            }

            const editors = getInputEditors();
            const source = window.WorkspaceFindSource;
            const active = source.mapMatch(snapshot, searchState.index);

            const expectedViews = Object.fromEntries(
                ["prefix", "raw", "suffix"].map(key => [
                    key, window.EditorSource.normalizeEditorText(snapshot.parts[key])
                ])
            );

            const verifiedRegions = new Set();

            if (!active.ok) {
                decoration.clearAll();
                return active.error;
            }

            if (reveal) {
                clearHistoryNavigation();

                for (const region of active.regions) {
                    window.WorkspaceLayout.revealInputRegion(region.region);
                }
            }

            for (const index of indices) {
                const mapped = source.mapMatch(snapshot, index);

                if (!mapped.ok) continue;

                for (const region of mapped.regions) {
                    const editor = editors[region.region];

                    if (!editor || region.end <= region.start) continue;

                    // Region-local ranges must refer to the current
                    // native editor, never a hidden or stale source.
                    if (!verifiedRegions.has(region.region)) {
                        if (editor.value !== expectedViews[region.region]) {
                            decoration.clearAll();
                            return "Editor source changed. Search again.";
                        }

                        verifiedRegions.add(region.region);
                    }

                    add(editor, region, index === searchState.index);
                }
            }

            if (!active.regions.length) {
                decoration.retain(new Set(groups.keys()));

                for (const [editor, ranges] of groups) {
                    decoration.show(editor, ranges);
                }

                return "This match consists of an implicit input separator.";
            }
        }

        decoration.retain(new Set(groups.keys()));

        let large = false;
        let revealed = false;

        for (const [editor, ranges] of groups) {
            const current = ranges.some(range => range.current);

            if (editor.value.length > decoration.MAX_MIRROR_LENGTH) large = true;

            const visible = decoration.show(editor, ranges, {
                reveal: reveal && current
            });

            if (current && visible) revealed = true;
        }

        if (reveal && !revealed) {
            return "The selected match is not currently visible.";
        }

        const notes = [];

        if (limited) {
            notes.push(`Highlighting the first ${limit.toLocaleString()} matches and the current match.`);
        }

        if (large) {
            notes.push("Large document: current-match line decoration only.");
        }

        return notes.join(" ");
    }

    workspaceFindPanel = window.WorkspaceFindPanel.create({
        presentMatch: presentWorkspaceFind,
        clearMatches: window.WorkspaceFindDecoration.clearAll,
        canReplace: canReplaceWorkspaceFind,
        publishReplacement: publishWorkspaceReplacement,
        replacementNotice(kind) {
            if (state.mode === "hotfix") return "";

            if (kind === "input" && inputFragments.isShared()) {
                return "Prefix and suffix edits also affect the other mode while input sharing is enabled.";
            }

            if (getWorkspaceFindOutputFragment(kind) && outputFragments.isShared()) {
                return "Output fragment edits also affect the other mode while output sharing is enabled.";
            }

            return "";
        },
        readTarget(kind, scope = "document") {
            const inputLabel = `${state.mode[0].toUpperCase()}${state.mode.slice(1)} input`;
            const outputLabel = state.outputView === "raw" ? "Raw output" : "Processed output";

            if (kind === "output") {
                return {
                    id: `output:${state.outputView}:${state.displayedHistoryId ?? "current"}`,
                    kind: "output",
                    source: output.value,
                    inputLabel, outputLabel
                };
            }

            const fragment = getWorkspaceFindOutputFragment(kind);

            if (fragment) {
                return {
                    id: fragment.id,
                    kind,
                    scope: "document",
                    supportsFragments: false,
                    parts: fragment.readParts(),
                    inputLabel, outputLabel
                };
            }

            const supportsFragments = state.mode !== "hotfix";

            if (!supportsFragments && ["prefix", "suffix"].includes(scope)) {
                scope = "document";
            }

            return {
                id: `input:${state.mode}`,
                kind: "input",
                scope,
                supportsFragments,
                parts: getEffectiveProtocolParts(),
                inputLabel, outputLabel
            };
        },

        resolveFocusTarget(active) {
            if ($("workspace").inert || document.querySelector(".app-header").inert) {
                return null;
            }

            if (active?.closest("#inputDocument")) return "input";
            if (active?.closest("#beforeOutputBlock")) return "output-prefix";
            if (active?.closest("#afterOutputBlock")) return "output-suffix";
            if (active?.closest("#outputCenterBlock")) return "output";

            // Do not capture shortcuts from unrelated editors,
            // root entry, interaction controls or modal dialogs.
            if (active?.matches("textarea, input, select, [contenteditable]")) return null;

            if (active?.closest(".app-footer")) return "output";

            if (active === document.body ||
                active?.closest(".toolbar")) return "input";

            return null;
        },

        restoreFocus(kind) {
            const fragment = getWorkspaceFindOutputFragment(kind);

            if (fragment) {
                window.WorkspaceLayout.revealOutputRegion(fragment.region);
                fragment.editor.focus();
                return;
            }

            const panelId = kind === "output" ? "outputPanel" : "inputPanel";

            window.WorkspaceLayout.revealPanel(panelId);

            if (kind === "output") output.focus();
            else if (state.inputView === "raw") getInputEditors().raw.focus();
            else rawInputModeButton.focus();
        }
    });

    setMode("shell");
    setOutputView("processed");
    window.WorkspaceLayout.refresh();
    void initializeMenuSettings();
})();
