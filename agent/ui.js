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

    async function paste(rawInput) {
        const parsed = await window.copyTerminal.parseAgentInput(rawInput);

        if (!parsed.ok) {
            const textarea = document.createElement("textarea");
            textarea.className = "agent-fallback-input";
            textarea.spellcheck = false;
            textarea.value = rawInput;
            textarea.placeholder = "Invalid Agent input.";
            container.replaceChildren(textarea);
            modules = [{ type: "unknown", getValue: () => textarea.value }];
            return parsed;
        }

        const elements = [];
        const nextModules = [];

        for (const module of parsed.modules) {
            let rendered;

            if (module.type === "unknown") {
                rendered = window.AgentModuleUI.raw.render(module.value, "unknown");
            } else {
                rendered = window.AgentModuleUI.text.render(module.value, module.type);
            }

            elements.push(rendered.element);
            nextModules.push({
                type: module.type,
                getValue: rendered.getValue
            });
        }

        container.replaceChildren(...elements);
        modules = nextModules;

        return { ok: true };
    }

    function getInput() {
        return modules.map(module => ({
            type: module.type,
            value: module.getValue()
        }));
    }

    function clear() {
        showEmpty();
    }

    showEmpty();
    window.AgentUI = { paste, getInput, clear };
})();
