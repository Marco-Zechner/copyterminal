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

    function showFallback(value) {
        const textarea = document.createElement("textarea");
        textarea.className = "agent-fallback-input";
        textarea.spellcheck = false;
        textarea.placeholder = "Invalid Agent input. Correct the text or paste again.";
        textarea.value = value;

        container.replaceChildren(textarea);
        modules = [{ getValue: () => textarea.value }];
    }

    async function paste(rawInput) {
        const parsed = await window.copyTerminal.parseAgentInput(rawInput);

        if (!parsed.ok) {
            showFallback(rawInput);
            return parsed;
        }

        const elements = [];
        const nextModules = [];

        if (parsed.rawBefore.length > 0) {
            elements.push(window.AgentModuleUI.raw.render(parsed.rawBefore, "unknown").element);
        }

        const textModule = window.AgentModuleUI.text.render(parsed.agentContent, "text");
        elements.push(textModule.element);
        nextModules.push(textModule);

        if (parsed.rawAfter.length > 0) {
            elements.push(window.AgentModuleUI.raw.render(parsed.rawAfter, "unknown").element);
        }

        container.replaceChildren(...elements);
        modules = nextModules;

        return { ok: true };
    }

    function getInput() {
        return modules.map(module => module.getValue()).join("\n");
    }

    function clear() {
        showEmpty();
    }

    showEmpty();

    window.AgentUI = { paste, getInput, clear };
})();
