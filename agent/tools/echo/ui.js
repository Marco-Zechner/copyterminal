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
        element.append(header, content);

        return {
            element,
            getModule: () => ({ type: "echo", value: textarea.value })
        };
    }
};
