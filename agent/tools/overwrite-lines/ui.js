window.AgentToolUI["overwrite-lines"] = {
    render(module, options = {}) {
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

        function label(text) {
            return Object.assign(document.createElement("div"), {
                className: "agent-module-title",
                textContent: text
            });
        }

        function input(value, placeholder, type = "text") {
            const field = document.createElement("input");

            field.className = "agent-tool-path";
            field.type = type;
            field.value = value ?? "";
            field.placeholder = placeholder;
            field.spellcheck = false;

            if (type === "number") field.min = "0";

            return field;
        }

        const pathInput = input(module.args.path, options.target ? "Document target" : "File path");
        pathInput.readOnly = Boolean(options.target);
        const startInput = input(module.args.start ?? "0", "Start line (0-based)", "number");
        const endInput = input(module.args.endExclude ?? "0", "End exclude", "number");
        const hashInput = input(module.args.expectedHash, "64 hexadecimal characters");
        const startsWithInput = input(module.args.startsWith, "Starts with (optional)");

        const rangeLabel = document.createElement("label");
        rangeLabel.className = "agent-tool-checkbox";

        const rangeInput = document.createElement("input");
        rangeInput.type = "checkbox";
        rangeInput.name = "expectedRange";
        rangeInput.checked = module.args.expectedRange === true || module.args.expectedRange === "true";

        rangeLabel.append(rangeInput, document.createTextNode(" Validate exact original range"));

        const expectedSection = document.createElement("div");

        const expectedArea = document.createElement("textarea");
        expectedArea.className = "agent-module-editor";
        expectedArea.value = module.expectedContent ?? "";
        expectedArea.placeholder = "Expected original content...";
        expectedArea.spellcheck = false;

        expectedSection.append(label("Expected original content"), expectedArea);

        function updateRangeVisibility() {
            expectedSection.hidden = !rangeInput.checked;
        }

        rangeInput.addEventListener("change", updateRangeVisibility);
        updateRangeVisibility();

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value ?? "";
        textarea.placeholder = "New content...";
        textarea.spellcheck = false;

        content.append(
            label(options.target ? "Document target" : "Path"),
            pathInput,
            label("Start (0-based)"),
            startInput,
            label("End (exclusive)"),
            endInput,
            label("Expected SHA-256 (optional)"),
            hashInput,
            label("Starts with (optional)"),
            startsWithInput,
            rangeLabel,
            expectedSection,
            label("New content"),
            textarea
        );

        window.LineEditor.attach(expectedArea, { source: module.expectedContent ?? "", pathInput });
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
                type: "overwrite-lines",
                args: {
                    path: pathInput.value,
                    start: startInput.value,
                    endExclude: endInput.value,
                    ...(hashInput.value !== "" ? { expectedHash: hashInput.value } : {}),
                    ...(startsWithInput.value !== "" ? { startsWith: startsWithInput.value } : {}),
                    ...(rangeInput.checked ? { expectedRange: true } : {})
                },
                expectedContent: rangeInput.checked ? window.LineEditor.getValue(expectedArea) : undefined,
                value: window.LineEditor.getValue(textarea)
            })
        };
    }
};