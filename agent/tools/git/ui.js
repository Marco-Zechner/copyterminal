window.AgentToolUI.git = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- git ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value ?? "";
        textarea.placeholder = "Git command, e.g. status --short";
        textarea.spellcheck = false;
        textarea.rows = 2;

        function updateHeader() {
            const command = textarea.value.trim();
            header.textContent = command ? `--- git - ${command} ---` : "--- git ---";
        }

        textarea.addEventListener("input", updateHeader);
        updateHeader();

        content.append(textarea);
        window.LineEditor.attach(textarea, { source: module.value ?? "", language: "git" });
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
            getModule: () => ({ type: "git", value: window.LineEditor.getValue(textarea) })
        };
    }
};
