window.AgentToolUI.exec = {
    render(module) {
        const profile = window.RuntimeMetadata.describePlatform(window.copyTerminal?.platform);
        const languageName = profile.name === "bash" ? "Bash"
            : profile.name === "powershell" ? "PowerShell" : "native shell";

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
        textarea.placeholder = `Single-line ${languageName} command...`;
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
                ? profile.nativeScriptTool
                    ? `Exec accepts one line. Use ${profile.nativeScriptTool} for multiline scripts.`
                    : "Exec accepts one line."
                : !command ? `Exec requires a ${languageName} command.` : "";
        }

        textarea.addEventListener("input", updateHeader);
        updateHeader();

        content.append(textarea);
        window.LineEditor.attach(textarea, {
            source: module.value ?? "",
            language: profile.language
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