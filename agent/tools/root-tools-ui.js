(() => {
    function createElement(tag, className, text) {
        const element = document.createElement(tag);

        element.className = className;

        if (text !== undefined) element.textContent = text;

        return element;
    }

    function createForm(module, description, editable) {
        const element = createElement("div", "agent-module agent-text-module");
        const header = createElement("div", "agent-module-header");
        const content = createElement("div", "agent-module-content");

        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        content.hidden = true;

        let pathInput = null;

        function updateHeader() {
            header.textContent = pathInput
                ? `--- ${module.type} - ${pathInput.value || "(missing path)"} ---`
                : `--- ${module.type} ---`;

            header.title = header.textContent;
        }

        if (editable) {
            pathInput = createElement("input", "agent-tool-path");
            pathInput.type = "text";
            pathInput.value = module.args?.path ?? "";
            pathInput.placeholder = "Absolute directory path...";
            pathInput.spellcheck = false;
            pathInput.setAttribute("aria-label", module.type === "verify-root"
                ? "Expected execution root"
                : "Destination execution root");

            content.append(
                createElement("div", "agent-module-title", "Directory path"),
                pathInput
            );

            pathInput.addEventListener("input", updateHeader);
        }

        const explanation = createElement("div", "side-card-text", description);

        content.append(explanation);
        element.append(header, content);

        function toggle() {
            content.hidden = !content.hidden;
            header.setAttribute("aria-expanded", String(!content.hidden));
        }

        header.addEventListener("click", toggle);
        header.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggle();
            }
        });

        updateHeader();

        return {
            element,
            getModule() {
                if (!pathInput) {
                    return { type: module.type, args: {}, value: "" };
                }

                const directory = pathInput.value;

                return {
                    type: module.type,
                    args: { path: directory },
                    value: `"${directory}"`
                };
            }
        };
    }

    window.AgentToolUI["verify-root"] = {
        render(module) {
            return createForm(module,
                "Verify the current execution root. Failure aborts the entire batch.", true);
        }
    };

    window.AgentToolUI["switch-root"] = {
        render(module) {
            return createForm(module,
                "Switch to an authorized directory. Failure aborts the entire batch. Authorization is managed in the Menu.", true);
        }
    };

    window.AgentToolUI["allowed-roots"] = {
        render(module) {
            return createForm(module,
                "List current, permanent and temporary authorized roots. This tool accepts no arguments.", false);
        }
    };
})();