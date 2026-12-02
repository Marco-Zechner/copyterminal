window.AgentToolUI.patch = {
    render(module, options = {}) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- patch ---";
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

        function input(value, placeholder) {
            return Object.assign(document.createElement("input"), {
                className: "agent-tool-path",
                value: value ?? "",
                placeholder,
                spellcheck: false
            });
        }

        const pathInput = input(module.args.path, options.target ? "Document target" : "File path...");
        pathInput.readOnly = Boolean(options.target);
        const hashInput = input(module.args.expectedHash, "64 hexadecimal characters");

        const dryRunLabel = document.createElement("label");
        dryRunLabel.className = "agent-tool-checkbox";

        const dryRunInput = document.createElement("input");
        dryRunInput.type = "checkbox";
        dryRunInput.name = "dryRun";
        dryRunInput.checked = module.args.dryRun === true || module.args.dryRun === "true";

        dryRunLabel.append(dryRunInput, document.createTextNode(" Dry run - validate without writing"));

        const textarea = document.createElement("textarea");
        textarea.className = "agent-module-editor";
        textarea.value = module.value ?? "";
        textarea.placeholder = "@@ -1 +1 @@\n-old content\n+new content";
        textarea.spellcheck = false;

        content.append(
            label(options.target ? "Document target" : "Path"), pathInput,
            label("Expected SHA-256 (optional)"), hashInput,
            dryRunLabel,
            label("Unified diff"), textarea
        );

        window.LineEditor.attach(textarea, { source: module.value ?? "", language: "diff" });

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
                type: "patch",
                args: {
                    path: pathInput.value,
                    ...(hashInput.value !== "" ? { expectedHash: hashInput.value } : {}),
                    dryRun: dryRunInput.checked
                },
                value: window.LineEditor.getValue(textarea),
                validCodeBlock: module.validCodeBlock
            })
        };
    }
};