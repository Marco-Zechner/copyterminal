window.AgentToolUI.write = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- write ---";

        const content = document.createElement("div");
        content.className = "agent-module-content";

        const pathLabel = document.createElement("div");
        pathLabel.className = "agent-module-title";
        pathLabel.textContent = "Path";

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.value = module.args.path ?? "";
        pathInput.placeholder = "File path...";

        const textLabel = document.createElement("div");
        textLabel.className = "agent-module-title";
        textLabel.textContent = "Content";

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value;
        textarea.spellcheck = false;

        content.append(pathLabel, pathInput, textLabel, textarea);
        element.append(header, content);

        return {
            element,
            getModule: () => ({
                type: "write",
                args: { path: pathInput.value },
                value: textarea.value
            })
        };
    }
};
