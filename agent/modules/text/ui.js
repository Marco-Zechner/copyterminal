window.AgentModuleUI = window.AgentModuleUI || {};

window.AgentModuleUI.text = {
    render(value) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const title = document.createElement("div");
        title.className = "agent-module-title";
        title.textContent = "Text";

        const textarea = document.createElement("textarea");
        textarea.className = "agent-text-input";
        textarea.spellcheck = false;
        textarea.placeholder = "Agent text...";
        textarea.value = value;

        element.append(title, textarea);

        return {
            element,
            getValue: () => textarea.value
        };
    }
};
