(() => {
    const container = document.getElementById("agentInputArea");
    let modules = [];

    function disposeEditors() {
        for (const textarea of container.querySelectorAll("textarea")) {
            window.LineEditor.detach(textarea);
        }
    }

    function showEmpty() {
        disposeEditors();
        const empty = document.createElement("div");
        empty.className = "agent-empty";
        empty.textContent = "Paste text containing @agent-start and @agent-end.";
        container.replaceChildren(empty);
        modules = [];
    }

    function renderModules(sourceModules) {
        const elements = [];
        const nextModules = [];

        for (const module of sourceModules) {
            let rendered;
            let getter;

            if (module.type === "unknown") {
                rendered = window.AgentModuleUI.raw.render(module.value, "unknown");
                getter = () => ({ type: "unknown", value: rendered.getValue() });
            } else if (module.type === "text") {
                rendered = window.AgentModuleUI.text.render(module.value, module.type);
                getter = () => ({ type: "text", value: rendered.getValue() });
            } else {
                const toolUI = window.AgentToolUI[module.type];

                if (!toolUI) {
                    rendered = window.AgentModuleUI.raw.render(module.value ?? "", "unknown");
                    getter = () => ({ type: "unknown", value: rendered.getValue() });
                } else {
                    rendered = toolUI.render(module);
                    getter = rendered.getModule;
                }
            }

            nextModules.push({ original: module, baseline: getter(), getModule: getter });
            elements.push(rendered.element);
        }

        disposeEditors();
        container.replaceChildren(...elements);
        modules = nextModules;
    }

    async function paste(rawInput) {
        const parsed = await window.copyTerminal.parseAgentInput(rawInput);

        if (!parsed.ok) {
            const textarea = document.createElement("textarea");
            textarea.className = "agent-fallback-input";
            textarea.spellcheck = false;
            textarea.value = parsed.cleanedInput ?? rawInput;
            textarea.placeholder = "Invalid Agent input.";
            disposeEditors();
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

    function loadModules(sourceModules) {
        renderModules(Array.isArray(sourceModules) ? sourceModules : []);
    }

    function getChanges() {
        return modules.filter(module => module.original).flatMap(({ original, baseline, getModule }) => {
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
    window.AgentUI = { paste, getInput, getChanges, clear, loadModules };
})();