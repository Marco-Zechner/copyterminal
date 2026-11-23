window.AgentToolUI["overwrite-lines"] = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- overwrite-lines ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.placeholder = "File path";
        pathInput.value = module.args.path ?? "";

        const startInput = document.createElement("input");
        startInput.className = "agent-tool-path";
        startInput.type = "number";
        startInput.min = "0";
        startInput.placeholder = "Start line (0-based)";
        startInput.value = module.args.start ?? "0";

        const endInput = document.createElement("input");
        endInput.className = "agent-tool-path";
        endInput.type = "number";
        endInput.min = "0";
        endInput.placeholder = "End exclude";
        endInput.value = module.args.endExclude ?? "0";

        const startsWithInput = document.createElement("input");
        startsWithInput.className = "agent-tool-path";
        startsWithInput.placeholder = "Starts with (optional)";
        startsWithInput.value = module.args.startsWith ?? "";

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value;
        textarea.placeholder = "New content...";

        content.append(
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Start (0-based)" }),
            startInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "End (exclusive)" }),
            endInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Starts with (optional)" }),
            startsWithInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "New content" }),
            textarea
        );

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
                type: "overwrite-lines",
                args: {
                    path: pathInput.value,
                    start: startInput.value,
                    endExclude: endInput.value,
                    ...(startsWithInput.value !== "" ? { startsWith: startsWithInput.value } : {})
                },
                value: textarea.value
            })
        };
    }
};
