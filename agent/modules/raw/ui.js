window.AgentModuleUI = window.AgentModuleUI || {};

window.AgentModuleUI.raw = {
    render(value, type = "unknown") {
        const element = document.createElement("div");
        element.className = "agent-module";

        const lineCount = value.length ? value.split(/\r\n|\r|\n/).length : 0;
        const charCount = Array.from(value).length;

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = `--- ${type} - ${lineCount} lines - ${charCount} char ---`;
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-textarea";
        textarea.readOnly = true;
        textarea.spellcheck = false;
        textarea.value = value;
        textarea.rows = Math.max(1, Math.min(lineCount, 20));

        content.append(textarea);
        window.LineEditor.attach(textarea);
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

        return { element, getValue: () => value };
    }
};
