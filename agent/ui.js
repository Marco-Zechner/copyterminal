(() => {
    const container = document.getElementById("agentInputArea");
    let modules = [];
    let protocolMode = "agent";
    let presentation = "tools";
    let selectedIndex = 0;
    let gridView = null;
    let gridShare = 43;
    const diagnosticAppearance = new WeakMap();

    function applyDiagnosticAppearance(element, diagnostics = []) {
        if (!element) return;

        const previous = diagnosticAppearance.get(element);

        if (!diagnostics.length) {
            if (!previous) return;

            delete element.dataset.diagnosticSeverity;
            delete element.dataset.diagnosticMessage;

            element.title = previous.title;

            if (previous.description === null) element.removeAttribute("aria-description");
            else element.setAttribute("aria-description", previous.description);

            diagnosticAppearance.delete(element);
            return;
        }

        const severity = diagnostics.some(item => item.severity === "error")
            ? "error" : "warning";

        const details = diagnostics.map(item =>
            `${item.severity === "error" ? "Error" : "Warning"}: ${item.message}`
        ).join("\n");

        if (previous?.details === details && previous?.severity === severity) return;

        const baseline = previous ?? {
            title: element.title,
            description: element.getAttribute("aria-description")
        };

        diagnosticAppearance.set(element, { ...baseline, details, severity });

        element.dataset.diagnosticSeverity = severity;
        element.dataset.diagnosticMessage = details;
        element.title = [baseline.title, details].filter(Boolean).join("\n");
        element.setAttribute("aria-description", details);
    }

    function applyFormDiagnostics(record) {
        if (!record.element) return;

        const diagnostics = record.diagnostics ?? [];

        applyDiagnosticAppearance(record.element, diagnostics);
        applyDiagnosticAppearance(
            record.element.querySelector(".agent-module-header"), diagnostics
        );
    }

    function setModuleDiagnostics(projected = new Map()) {
        for (let index = 0; index < modules.length; index++) {
            const record = modules[index];

            record.diagnostics = projected.get(index) ?? [];

            applyFormDiagnostics(record);
        }

        if (gridView) {
            for (const block of container.querySelectorAll(".agent-grid-block")) {
                const index = Number(block.dataset.moduleIndex);

                applyDiagnosticAppearance(block, projected.get(index) ?? []);
            }
        }
    }

    function destroyGrid() {
        gridView?.destroy();
        gridView = null;
    }

    function disposeEditors() {
        const editors = new Set(container.querySelectorAll("textarea"));

        // A form may temporarily be detached from the visible document.
        // Its editor resources still belong to the loaded module.
        for (const record of modules) {
            if (!record.element) continue;

            for (const textarea of record.element.querySelectorAll("textarea")) {
                editors.add(textarea);
            }
        }

        for (const textarea of editors) {
            window.LineEditor.detach(textarea);
        }
    }

    function showEmpty() {
        destroyGrid();
        disposeEditors();
        selectedIndex = 0;
        const empty = document.createElement("div");
        empty.className = "agent-empty";
        empty.textContent = protocolMode === "hotfix"
            ? "Paste text containing @hotfix-start and @hotfix-end."
            : "Paste text containing @agent-start and @agent-end.";
        container.replaceChildren(empty);
        modules = [];
    }

    function setProtocolMode(mode) {
        if (mode !== "agent" && mode !== "hotfix") {
            throw new Error(`Unknown rendered protocol mode: ${mode}`);
        }

        if (mode === protocolMode) return false;

        // Verify configuration before disposing the previous document.
        if (mode === "hotfix" && !window.HotfixSchema) {
            throw new Error("Hotfix rendering configuration is unavailable.");
        }

        protocolMode = mode;
        showEmpty();

        return true;
    }

    function assertSupportedModules(sourceModules) {
        if (protocolMode !== "hotfix") return;

        const { ARGUMENTS, TARGET } = window.HotfixSchema;

        for (const module of sourceModules) {
            if (module.dynamicTool === true) {
                throw new Error("Dynamic tools are not supported in Hotfix.");
            }

            if (module.type === "text" || module.type === "section") continue;

            if (!Object.hasOwn(ARGUMENTS, module.type)) {
                throw new Error(`Unsupported rendered Hotfix tool: ${module.type}`);
            }

            const allowed = ARGUMENTS[module.type];
            const args = module.args ?? {};

            if (Object.keys(args).some(key => !allowed.includes(key))) {
                throw new Error(`Unsupported rendered Hotfix arguments for ${module.type}`);
            }

            if (allowed.includes("path") && args.path !== TARGET) {
                throw new Error("Rendered Hotfix tools require the agent-input target.");
            }
        }
    }

    function createModuleRecord(module) {
        return {
            original: module,
            baseline: null,
            element: null,
            getModule: null
        };
    }

    function ensureRendered(record) {
        if (record.element) return record.element;

        const module = record.original;
        let rendered, getter;

        if (module.type === "unknown") {
            rendered = window.AgentModuleUI.raw.render(module.value, "unknown");
            getter = () => ({ type: "unknown", value: rendered.getValue() });
        } else if (module.type === "text") {
            rendered = window.AgentModuleUI.text.render(module.value, module.type);
            getter = () => ({ type: "text", value: rendered.getValue() });
        } else {
            const toolUI = module.dynamicTool === true
                ? window.AgentDynamicToolUI
                : window.AgentToolUI[module.type];

            if (module.dynamicTool === true && !toolUI) {
                throw new Error("Dynamic tool rendering is unavailable. Return to Raw.");
            }

            if (!toolUI) {
                rendered = window.AgentModuleUI.raw.render(module.value ?? "", "unknown");
                getter = () => ({ type: "unknown", value: rendered.getValue() });
            } else {
                rendered = toolUI.render(module, protocolMode === "hotfix"
                    ? window.HotfixSchema.renderOptions : undefined);
                getter = rendered.getModule;
            }
        }

        record.baseline = getter();
        record.getModule = getter;
        record.element = rendered.element;
        record.element.dataset.moduleType = module.type;

        const boundaryPattern = protocolMode === "hotfix"
            ? /(?:^|\r\n|\r|\n)[ \t]*@hotfix-(?:start|end)\b/
            : /(?:^|\r\n|\r|\n)[ \t]*@agent-(?:start|end)\b/;

        if (module.type === "text" && boundaryPattern.test(module.value ?? "")) {
            record.element.dataset.containsBoundary = "true";
        }

        record.element.addEventListener("focusin", () => {
            if (presentation !== "tools") return;

            const index = modules.indexOf(record);

            if (index >= 0) selectedIndex = index;
        });

        if (record.diagnostics?.length) applyFormDiagnostics(record);

        return record.element;
    }

    function renderPresentation() {
        destroyGrid();

        if (!modules.length) {
            showEmpty();
            return;
        }

        if (presentation === "grid") {
            gridView = window.AgentGridUI.create({
                records: modules,
                initialSelection: selectedIndex,
                initialShare: gridShare,
                getForm: ensureRendered,
                onSelection: index => { selectedIndex = index; },
                onShare: share => { gridShare = share; }
            });

            container.replaceChildren(gridView.element);
            gridView.resize();
        } else {
            container.replaceChildren(...modules.map(ensureRendered));
        }
    }

    function renderModules(sourceModules, selection = 0) {
        assertSupportedModules(sourceModules);
        destroyGrid();
        disposeEditors();

        modules = sourceModules.map(createModuleRecord);
        selectedIndex = Math.max(0, Math.min(modules.length - 1, selection));

        renderPresentation();
    }

    function setPresentation(next) {
        if (next !== "tools" && next !== "grid") {
            throw new Error(`Unknown Agent presentation: ${next}`);
        }

        if (next === presentation) return true;

        // A parse-error fallback is not a sequence of parsed modules.
        if (modules.some(record => !record.original)) return false;

        presentation = next;
        renderPresentation();

        return true;
    }

    function selectModule(index) {
        if (!Number.isInteger(index) || index < 0 || index >= modules.length) {
            return false;
        }

        if (gridView) return gridView.select(index);

        selectedIndex = index;

        return true;
    }

    function clearHistoryTarget() {
        for (const record of modules) {
            if (record.element) delete record.element.dataset.historyTarget;
        }

        for (const block of container.querySelectorAll(".agent-grid-block")) {
            delete block.dataset.historyTarget;
        }
    }

    function revealModule(index, { fallback = false } = {}) {
        if (!selectModule(index)) return false;

        clearHistoryTarget();

        const form = ensureRendered(modules[index]);
        const mapping = fallback ? "fallback" : "true";

        form.dataset.historyTarget = mapping;

        if (gridView) {
            gridView.resize();

            const block = Array.from(container.querySelectorAll(".agent-grid-block"))
                .find(item => Number(item.dataset.moduleIndex) === index);

            if (!block) return false;

            block.dataset.historyTarget = mapping;
            block.scrollIntoView({ block: "nearest", inline: "nearest" });

            return true;
        }

        const content = form.querySelector(".agent-module-content");
        const header = form.querySelector(".agent-module-header");

        // Reuse the form's normal expansion action so that aria-expanded,
        // visibility and any existing editor refresh behavior stay consistent.
        if (content?.hidden && header) header.click();

        (header ?? form).scrollIntoView({
            block: "start", inline: "nearest"
        });

        return true;
    }

    function comparableArgs(args) {
        if (!args) return null;

        return Object.entries(args)
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => [
                key,
                typeof value === "boolean" || typeof value === "number" ? String(value) : value
            ])
            .sort(([a], [b]) => a.localeCompare(b));
    }

    function sameModuleContent(a, b) {
        const fields = [
            "type", "value", "oldContent", "newContent",
            "expectedContent", "validCodeBlock", "transportEscaped",
            "dynamicTool", "payloadMode"
        ];

        return fields.every(key => a[key] === b[key])
            && JSON.stringify(a.dynamicDefinition ?? null) === JSON.stringify(b.dynamicDefinition ?? null)
            && JSON.stringify(a.dynamicHelpNames ?? []) === JSON.stringify(b.dynamicHelpNames ?? [])
            && JSON.stringify(comparableArgs(a.args)) === JSON.stringify(comparableArgs(b.args));
    }

    function rebaseModules(sourceModules, nextPresentation = presentation) {
        if (nextPresentation !== "tools" && nextPresentation !== "grid") {
            throw new Error(`Unknown Agent presentation: ${nextPresentation}`);
        }

        const nextModules = Array.isArray(sourceModules) ? sourceModules : [];
        assertSupportedModules(nextModules);

        // A reparse may shift every subsequent source range after a
        // single edit. Those range changes do not require new editors.
        const effective = getInput();

        const reusable = nextModules.length === modules.length
            && modules.every(record => record.original)
            && nextModules.every((module, index) => sameModuleContent(module, effective[index]));

        if (!reusable) {
            // Choose the presentation before creating forms. Entering
            // Grid directly from Raw must not eagerly build every editor.
            presentation = nextPresentation;
            renderModules(nextModules, selectedIndex);
            return false;
        }

        // Snapshot all form values before changing the editing baselines.
        const baselines = modules.map(record => record.getModule?.() ?? null);

        for (let index = 0; index < modules.length; index++) {
            const record = modules[index];

            record.original = nextModules[index];
            record.baseline = baselines[index];
        }

        setPresentation(nextPresentation);

        return true;
    }

    async function paste(rawInput) {
        const mode = protocolMode;
        const parsed = await (mode === "hotfix"
            ? window.copyTerminal.parseHotfixInput(rawInput)
            : window.copyTerminal.parseAgentInput(rawInput));

        if (mode !== protocolMode) {
            return { ok: false, error: "Rendered protocol mode changed during parsing." };
        }

        if (!parsed.ok) {
            const textarea = document.createElement("textarea");
            textarea.className = "agent-fallback-input";
            textarea.spellcheck = false;
            textarea.value = parsed.cleanedInput ?? rawInput;
            textarea.placeholder = "Invalid Agent input.";
            destroyGrid();
            disposeEditors();
            selectedIndex = 0;
            container.replaceChildren(textarea);
            window.LineEditor.attach(textarea, {
                source: parsed.cleanedInput ?? rawInput,
                language: "agent"
            });
            modules = [{ type: "unknown", getModule: () => ({ type: "unknown", value: window.LineEditor.getValue(textarea) }) }];
            return parsed;
        }

        renderModules(parsed.modules);
        return { ok: true };
    }

    function loadModules(sourceModules, nextPresentation = presentation, selection = 0) {
        if (nextPresentation !== "tools" && nextPresentation !== "grid") {
            throw new Error(`Unknown Agent presentation: ${nextPresentation}`);
        }

        presentation = nextPresentation;

        renderModules(
            Array.isArray(sourceModules) ? sourceModules : [],
            Number.isInteger(selection) ? selection : 0
        );
    }

    function getChanges() {
        return modules.filter(module => module.original && module.getModule).flatMap(({ original, baseline, getModule }) => {
            const current = getModule();
            const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
            if (!changed(baseline, current)) return [];
            const updated = { ...original };
            for (const key of ["value", "oldContent", "newContent", "expectedContent"]) {
                if (changed(baseline[key], current[key])) updated[key] = current[key];
            }
            if (baseline.args || current.args) {
                updated.args = { ...original.args };
                for (const key of new Set([...Object.keys(baseline.args || {}), ...Object.keys(current.args || {})])) {
                    if (!changed(baseline.args?.[key], current.args?.[key])) continue;
                    if (current.args?.[key] === undefined) delete updated.args[key];
                    else updated.args[key] = current.args[key];
                }
            }
            return [{ original, updated }];
        });
    }

    function getInput() {
        const changes = new Map(getChanges().map(change => [change.original, change.updated]));
        return modules.map(module => module.original ? changes.get(module.original) || module.original : module.getModule());
    }

    function clear() {
        showEmpty();
    }

    showEmpty();
    window.AgentUI = {
        paste, getInput, getChanges, clear, loadModules, rebaseModules,
        setProtocolMode, getProtocolMode: () => protocolMode,
        setPresentation, selectModule, setModuleDiagnostics,
        revealModule, clearHistoryTarget,
        getOriginalModules: () => modules.map(record => record.original),
        getSelection: () => modules.length ? selectedIndex : -1,
        getPresentation: () => presentation
    };
})();