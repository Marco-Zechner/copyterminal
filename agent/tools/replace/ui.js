window.AgentToolUI.replace = {
    render(module, options = {}) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- replace ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.placeholder = options.target ? "Document target" : "File path";
        pathInput.readOnly = Boolean(options.target);
        pathInput.value = module.args.path ?? "";

        const countInput = document.createElement("input");
        countInput.className = "agent-tool-path";
        countInput.type = "number";
        countInput.min = "0";
        countInput.placeholder = "Default: 1; 0 = all";
        countInput.value = module.args.count ?? "";

        const expectedInput = document.createElement("input");
        expectedInput.className = "agent-tool-path";
        expectedInput.type = "number";
        expectedInput.min = "0";
        expectedInput.name = "expected";
        expectedInput.placeholder = "Exact expected replacement count";
        expectedInput.value = module.args.expected ?? "";

        function checkbox(name, label) {
            const element = document.createElement("label");
            element.className = "agent-tool-checkbox";

            const input = document.createElement("input");
            input.type = "checkbox";
            input.name = name;
            input.checked = module.args[name] === true || module.args[name] === "true";

            element.append(input, document.createTextNode(label));

            return { element, input };
        }

        const dryRun = checkbox("dryRun", "Dry run (preview only)");
        const whitespace = checkbox("whitespaceInsensitive", "Ignore horizontal whitespace (whole lines)");

        const hashInput = document.createElement("input");
        hashInput.className = "agent-tool-path";
        hashInput.placeholder = "64 hexadecimal characters";
        hashInput.value = module.args.expectedHash ?? "";
        hashInput.spellcheck = false;

        const oldArea = document.createElement("textarea");
        oldArea.className = "agent-module-editor";
        oldArea.placeholder = "Old content...";
        oldArea.value = module.oldContent;

        const newArea = document.createElement("textarea");
        newArea.className = "agent-module-editor";
        newArea.placeholder = "New content...";
        newArea.value = module.newContent;

        content.append(
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: options.target ? "Document target" : "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Count (default 1; 0 = all)" }),
            countInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected replacements (optional)" }),
            expectedInput,
            dryRun.element,
            whitespace.element,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected SHA-256 (optional)" }),
            hashInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Old content" }),
            oldArea,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "New content" }),
            newArea
        );

        window.LineEditor.attachComparison(oldArea, newArea, {
            beforeSource: module.oldContent ?? "",
            afterSource: module.newContent ?? "",
            pathInput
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
            getModule: () => ({
                type: "replace",
                args: {
                    path: pathInput.value,
                    ...(countInput.value !== "" ? { count: countInput.value } : {}),
                    ...(expectedInput.value !== "" ? { expected: expectedInput.value } : {}),
                    ...(hashInput.value !== "" ? { expectedHash: hashInput.value } : {}),
                    ...(dryRun.input.checked ? { dryRun: true } : {}),
                    ...(whitespace.input.checked ? { whitespaceInsensitive: true } : {})
                },
                oldContent: window.LineEditor.getValue(oldArea),
                newContent: window.LineEditor.getValue(newArea)
            })
        };
    }
};
