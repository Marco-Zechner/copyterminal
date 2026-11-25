window.AgentToolUI.echo = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = `--- echo - 1 line - ${module.value.length} char ---`;

        const content = document.createElement("div");
        content.className = "agent-module-content";

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value;
        textarea.spellcheck = false;

        textarea.addEventListener("input", () => {
            header.textContent = `--- echo - 1 line - ${textarea.value.length} char ---`;
        });

        content.append(textarea);
        window.LineEditor.attach(textarea, { source: module.value ?? "" });
        element.append(header, content);

        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");
        content.hidden = true;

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
            getModule: () => ({ type: "echo", value: window.LineEditor.getValue(textarea) })
        };
    }
};

