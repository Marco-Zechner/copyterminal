window.AgentToolUI["copy-file"] = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- copy-file ---";

        const content = document.createElement("div");
        content.className = "agent-module-content";

        const pathInput = document.createElement("input");
        pathInput.className = "agent-tool-path";
        pathInput.value = module.args?.path ?? "";
        pathInput.placeholder = "File path...";
        pathInput.setAttribute("aria-label", "File to register for clipboard transfer");

        content.append(
            Object.assign(document.createElement("div"), {
                className: "agent-module-title", textContent: "Path"
            }),
            pathInput,
            Object.assign(document.createElement("div"), {
                className: "agent-module-title",
                textContent: "Registers a file for the Copy file button. Does not change the clipboard."
            })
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
            getModule: () => ({
                type: "copy-file", args: { path: pathInput.value }, value: ""
            })
        };
    }
};