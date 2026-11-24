window.AgentToolUI.delete = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- delete ---";

        const content = document.createElement("div");
        content.className = "agent-module-content";

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.value = module.args.path ?? "";
        pathInput.placeholder = "File path...";

        const linesInput = document.createElement("input");
        linesInput.className = "agent-tool-path";
        linesInput.type = "number";
        linesInput.min = "0";
        linesInput.value = module.args["has-lines"] ?? "";
        linesInput.placeholder = "Expected line count (optional)";

        const hashInput = document.createElement("input");
        hashInput.className = "agent-tool-path";
        hashInput.placeholder = "64 hexadecimal characters";
        hashInput.value = module.args.expectedHash ?? "";
        hashInput.spellcheck = false;

        content.append(
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected lines (optional)" }),
            linesInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected SHA-256 (optional)" }),
            hashInput
        );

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
            getModule: () => {
                const args = { path: pathInput.value };
                if (linesInput.value !== "") args["has-lines"] = linesInput.value;
                if (hashInput.value !== "") args.expectedHash = hashInput.value;

                return { type: "delete", args, value: "" };
            }
        };
    }
};

