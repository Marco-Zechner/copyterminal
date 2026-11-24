window.AgentToolUI.replace = {
    render(module) {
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
        pathInput.placeholder = "File path";
        pathInput.value = module.args.path ?? "";

        const countInput = document.createElement("input");
        countInput.className = "agent-tool-path";
        countInput.type = "number";
        countInput.min = "0";
        countInput.placeholder = "Count (unlimited)";
        countInput.value = module.args.count ?? "";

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
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Count (unlimited by default)" }),
            countInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected SHA-256 (optional)" }),
            hashInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Old content" }),
            oldArea,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "New content" }),
            newArea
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
                type: "replace",
                args: {
                    path: pathInput.value,
                    ...(countInput.value !== "" ? { count: countInput.value } : {}),
                    ...(hashInput.value !== "" ? { expectedHash: hashInput.value } : {})
                },
                oldContent: oldArea.value,
                newContent: newArea.value
            })
        };
    }
};
