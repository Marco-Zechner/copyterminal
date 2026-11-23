window.AgentModuleUI = window.AgentModuleUI || {};

window.AgentModuleUI.raw = {
    render(value) {
        const element = document.createElement("div");
        element.className = "agent-module agent-raw-module";

        const lineCount = value.length ? value.split(/\r\n|\r|\n/).length : 0;
        const charCount = Array.from(value).length;

        const header = document.createElement("div");
        header.className = "agent-raw-header";

        const summary = document.createElement("span");
        summary.textContent = `--- ${lineCount} lines · ${charCount} chars`;

        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.textContent = "v";
        toggle.setAttribute("aria-expanded", "false");

        const closing = document.createElement("span");
        closing.textContent = "---";

        header.append(summary, toggle, closing);

        const content = document.createElement("div");
        content.className = "agent-raw-content";
        content.hidden = true;

        const textarea = document.createElement("textarea");
        textarea.className = "agent-raw-text";
        textarea.readOnly = true;
        textarea.spellcheck = false;
        textarea.value = value;
        textarea.rows = Math.max(1, Math.min(lineCount, 20));

        content.append(textarea);
        element.append(header, content);

        toggle.addEventListener("click", () => {
            const expanded = content.hidden;
            content.hidden = !expanded;
            toggle.textContent = expanded ? "/\\" : "v";
            toggle.setAttribute("aria-expanded", String(expanded));
        });

        return element;
    }
};
