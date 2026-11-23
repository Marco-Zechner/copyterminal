(() => {
    const container = document.getElementById("agentInputArea");
    let modules = [];

    async function paste(rawInput) {
        const parsed = await window.copyTerminal.parseAgentInput(rawInput);

        if (!parsed.ok) return parsed;

        const elements = [];
        const nextModules = [];

        if (parsed.rawBefore.length > 0) {
            elements.push(window.AgentModuleUI.raw.render(parsed.rawBefore));
        }

        const textModule = window.AgentModuleUI.text.render(parsed.agentContent);
        elements.push(textModule.element);
        nextModules.push(textModule);

        if (parsed.rawAfter.length > 0) {
            elements.push(window.AgentModuleUI.raw.render(parsed.rawAfter));
        }

        container.replaceChildren(...elements);
        modules = nextModules;

        return { ok: true };
    }

    function getInput() {
        return modules.map(module => module.getValue()).join("\n");
    }

    window.AgentUI = { paste, getInput };
})();
