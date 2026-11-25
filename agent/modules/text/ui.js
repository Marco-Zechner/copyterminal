window.AgentModuleUI = window.AgentModuleUI || {};

window.AgentModuleUI.text = {
    render(value, type = "text") {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-textarea agent-module-editor";
        textarea.spellcheck = false;
        textarea.placeholder = "Agent text...";
        textarea.value = value;

        function updateHeader() {
            const lineCount = textarea.value.length ? textarea.value.split(/\r\n|\r|\n/).length : 0;
            const charCount = Array.from(textarea.value).length;
            header.textContent = `--- ${type} - ${lineCount} lines - ${charCount} char ---`;
        }

        updateHeader();
        textarea.addEventListener("input", updateHeader);

        content.append(textarea);
        window.LineEditor.attach(textarea, { source: value });
        element.append(header, content);

        const toggle = () => {
            content.hidden = !content.hidden;
            header.setAttribute("aria-expanded", String(!content.hidden));
        };

        header.addEventListener("click", toggle);
        header.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggle();
            }
        });

        return {
            element,
            getValue: () => window.LineEditor.getValue(textarea)
        };
    }
};
