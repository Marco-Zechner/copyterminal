window.AgentToolUI.search = {
    render(module, options = {}) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- search ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        function label(text) {
            const result = document.createElement("div");
            result.className = "agent-module-title";
            result.textContent = text;
            return result;
        }

        function input(value, placeholder, type = "text") {
            const result = document.createElement("input");
            result.className = type === "checkbox" ? "agent-tool-checkbox-input" : "agent-tool-path";
            result.type = type;
            result.value = value;
            result.placeholder = placeholder;
            if (type === "number") result.min = "0";
            return result;
        }

        const queryInput = input(module.args.query ?? "", "Search text or regex...");
        const documentOnly = options.mode === "hotfix";
        const pathInput = input(module.args.path ?? "", documentOnly ? "Document target" : "Directory or file path");
        pathInput.readOnly = documentOnly;
        const regexInput = input("", "Treat query as regular expression", "checkbox");
        regexInput.checked = module.args.regex === true || module.args.regex === "true";

        const caseInput = input("", "Case-sensitive", "checkbox");
        caseInput.checked = module.args.caseSensitive === true || module.args.caseSensitive === "true";

        const allInput = input("", "Include ignored files", "checkbox");
        allInput.checked = String(module.args.all).toLowerCase() === "true";
        const aroundInput = input(module.args.linesAround ?? "0", "Context lines", "number");
        const entriesInput = input(module.args.maxEntries ?? "40", "Maximum matches", "number");
        const filesInput = input(module.args.maxFiles ?? "500", "Maximum files", "number");
        const depthInput = input(module.args.depth ?? "8", "Maximum depth", "number");

        function checkboxLabel(text, checkbox) {
            const wrapper = document.createElement("label");
            wrapper.className = "agent-tool-checkbox";
            wrapper.append(checkbox, document.createTextNode(` ${text}`));
            return wrapper;
        }

        content.append(
            label("Query"),
            queryInput,
            label(documentOnly ? "Document target" : "Path"),
            pathInput,
            checkboxLabel("Regex", regexInput),
            checkboxLabel("Case-sensitive", caseInput),
            ...(!documentOnly ? [checkboxLabel("Include ignored files", allInput)] : []),
            label("Lines around match"),
            aroundInput,
            label("Maximum displayed matches"),
            entriesInput,
            ...(!documentOnly ? [
                label("Maximum files searched"), filesInput,
                label("Maximum directory depth"), depthInput
            ] : [])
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
                type: "search",
                args: {
                    query: queryInput.value,
                    path: pathInput.value,
                    regex: regexInput.checked,
                    caseSensitive: caseInput.checked,
                    linesAround: aroundInput.value,
                    maxEntries: entriesInput.value,
                    ...(!documentOnly ? {
                        all: allInput.checked,
                        maxFiles: filesInput.value,
                        depth: depthInput.value
                    } : {})
                },
                value: ""
            })
        };
    }
};
