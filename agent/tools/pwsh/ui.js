window.AgentToolUI.pwsh = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- pwsh ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value;
        textarea.placeholder = "PowerShell script...";

        content.append(textarea);
        textarea.spellcheck = false;
        window.LineEditor.attach(textarea, { source: module.value ?? "", language: "powershell" });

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
            getModule: () => ({ type: "pwsh", value: window.LineEditor.getValue(textarea) })
        };
    }
};
