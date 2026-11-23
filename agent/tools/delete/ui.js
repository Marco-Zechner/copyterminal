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

        content.append(
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Path" }),
            pathInput,
            Object.assign(document.createElement("div"), { className: "agent-module-title", textContent: "Expected lines (optional)" }),
            linesInput
        );

        element.append(header, content);

        return {
            element,
            getModule: () => {
                const args = { path: pathInput.value };
                if (linesInput.value !== "") args["has-lines"] = linesInput.value;
                return { type: "delete", args, value: "" };
            }
        };
    }
};
