window.AgentToolUI.exec = {
    render(module) {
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
        textarea.className = "agent-module-editor agent-exec-editor";
        textarea.value = module.value ?? "";
        textarea.placeholder = "Single-line PowerShell command...";
        textarea.spellcheck = false;
        textarea.rows = 1;
        textarea.setAttribute("wrap", "off");

        function updateHeader() {
            const command = textarea.value.trim();
            const multiline = /[\r\n]/.test(textarea.value);

            header.textContent = command
                ? `--- exec - ${command} ---`
                : "--- exec ---";

            if (multiline) {
                header.textContent = "--- exec - Invalid multiline command ---";
            }

            textarea.setAttribute("aria-invalid", String(multiline || !command));
            textarea.title = multiline
                ? "Exec accepts one line. Use pwsh for multiline scripts."
                : !command ? "Exec requires a PowerShell command." : "";
        }

        textarea.addEventListener("input", updateHeader);
        updateHeader();

        content.append(textarea);
        window.LineEditor.attach(textarea, {
            source: module.value ?? "",
            language: "powershell"
        });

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
            getModule: () => ({ type: "exec", value: window.LineEditor.getValue(textarea) })
        };
    }
};