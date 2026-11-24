window.AgentToolUI.tree = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- tree ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        function makeLabel(text) {
            const label = document.createElement("div");
            label.className = "agent-module-title";
            label.textContent = text;
            return label;
        }

        function makeInput(value, placeholder, type = "text") {
            const input = document.createElement("input");
            input.className = "agent-tool-path";
            input.type = type;
            input.value = value;
            input.placeholder = placeholder;
            if (type === "number") input.min = "0";
            return input;
        }

        const pathInput = makeInput(module.args.path ?? "", "Directory or file path");
        const depthInput = makeInput(module.args.depth ?? "3", "Depth", "number");
        const maxEntriesInput = makeInput(module.args.maxEntries ?? "150", "Maximum entries", "number");
        const regexInput = makeInput(module.args.regex ?? "", String.raw`Regex, e.g. \.cs$`);

        const allInput = document.createElement("input");
        allInput.type = "checkbox";
        allInput.checked = String(module.args.all).toLowerCase() === "true";
        const allLabel = document.createElement("label");
        allLabel.className = "agent-tool-checkbox";
        allLabel.append(allInput, document.createTextNode(" Include ignored files"));

        content.append(
            makeLabel("Path"),
            pathInput,
            makeLabel("Maximum depth (default 3)"),
            depthInput,
            makeLabel("Maximum entries (default 150)"),
            maxEntriesInput,
            makeLabel("Regex filter (optional, relative paths)"),
            regexInput, allLabel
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
                type: "tree",
                args: {
                    path: pathInput.value, all: allInput.checked,
                    depth: depthInput.value,
                    maxEntries: maxEntriesInput.value,
                    ...(regexInput.value.trim() ? { regex: regexInput.value } : {})
                },
                value: ""
            })
        };
    }
};
