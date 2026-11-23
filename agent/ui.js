(() => {
    const container = document.getElementById("agentInputArea");
    let modules = [];

    function showEmpty() {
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

            if (module.type === "unknown") {
                rendered = window.AgentModuleUI.raw.render(module.value, "unknown");
                nextModules.push({ getModule: () => ({ type: "unknown", value: rendered.getValue() }) });
            } else if (module.type === "text") {
                rendered = window.AgentModuleUI.text.render(module.value, module.type);
                nextModules.push({ getModule: () => ({ type: "text", value: rendered.getValue() }) });
            } else {
                const toolUI = window.AgentToolUI[module.type];

                if (!toolUI) {
                    rendered = window.AgentModuleUI.raw.render(module.value ?? "", "unknown");
                    nextModules.push({ getModule: () => ({ type: "unknown", value: rendered.getValue() }) });
                } else {
                    rendered = toolUI.render(module);
                    nextModules.push(rendered);
                }
            }

            elements.push(rendered.element);
        }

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
            container.replaceChildren(textarea);
            window.LineEditor.attach(textarea);
            modules = [{ type: "unknown", getModule: () => ({ type: "unknown", value: textarea.value }) }];
            return parsed;
        }

        renderModules(parsed.modules);
        return { ok: true };
    }

    function loadModules(sourceModules) {
        renderModules(Array.isArray(sourceModules) ? sourceModules : []);
    }

    function getInput() {
        return modules.map(module => module.getModule());
    }

    function clear() {
        showEmpty();
    }

    showEmpty();
    window.AgentUI = { paste, getInput, clear, loadModules };
})();