window.AgentToolUI.read = {
    render(module, options = {}) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- read ---";

        const content = document.createElement("div");
        content.className = "agent-module-content";

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.value = module.args.path ?? "";
        pathInput.placeholder = options.target ? "Document target" : "File path..."; pathInput.readOnly = Boolean(options.target);

        const startInput = document.createElement("input");
        startInput.className = "agent-tool-path";
        startInput.type = "number";
        startInput.min = "0";
        startInput.value = module.args.start ?? "0";
        startInput.placeholder = "Start line";

        const linesInput = document.createElement("input");
        linesInput.className = "agent-tool-path";
        linesInput.type = "number";
        linesInput.min = "0";
        linesInput.value = module.args.lines ?? "";
        linesInput.placeholder = "Lines (optional)";

        content.append(
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: options.target ? "Document target" : "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Start (0-based)" }),
            startInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Lines (optional)" }),
            linesInput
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
                const args = { path: pathInput.value, start: startInput.value };
                if (linesInput.value !== "") args.lines = linesInput.value;
                return { type: "read", args, value: "" };
            }
        };
    }
};

