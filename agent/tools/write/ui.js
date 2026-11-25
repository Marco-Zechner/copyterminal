window.AgentToolUI.write = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- write ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const pathLabel = document.createElement("div");
        pathLabel.className = "agent-module-title";
        pathLabel.textContent = "Path";

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.value = module.args.path ?? "";
        pathInput.placeholder = "File path...";

        const hashLabel = document.createElement("div");
        hashLabel.className = "agent-module-title";
        hashLabel.textContent = "Expected SHA-256 (optional)";

        const hashInput = document.createElement("input");
        hashInput.className = "agent-tool-path";
        hashInput.placeholder = "64 hexadecimal characters";
        hashInput.value = module.args.expectedHash ?? "";
        hashInput.spellcheck = false;

        const overwriteLabel = document.createElement("label");
        overwriteLabel.className = "agent-tool-checkbox";

        const overwriteInput = document.createElement("input");
        overwriteInput.type = "checkbox";
        overwriteInput.checked = module.args.overwrite === "true" || module.args.overwrite === true;

        overwriteLabel.append(overwriteInput, document.createTextNode(" Overwrite existing file"));

        const textLabel = document.createElement("div");
        textLabel.className = "agent-module-title";
        textLabel.textContent = "Content";

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value;
        textarea.spellcheck = false;

        content.append(pathLabel, pathInput, overwriteLabel, hashLabel, hashInput, textLabel, textarea);
        window.LineEditor.attach(textarea, { source: module.value ?? "", pathInput });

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
            getModule: () => ({
                type: "write",
                args: {
                    path: pathInput.value,
                    overwrite: overwriteInput.checked,
                    ...(hashInput.value !== "" ? { expectedHash: hashInput.value } : {})
                },
                value: window.LineEditor.getValue(textarea),
                validCodeBlock: module.validCodeBlock
            })
        };
    }
};
