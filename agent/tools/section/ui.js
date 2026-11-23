window.AgentToolUI.section = {
    render(module) {
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const label = document.createElement("div");
        label.className = "agent-module-title";
        label.textContent = "Section title";

        const input = document.createElement("input");
        input.className = "agent-tool-path";
        input.value = module.args?.title ?? module.args?.name ?? "";

        function updateHeader() {
            header.textContent = `--- section: ${input.value.trim() || "(untitled)"} ---`;
        }

        input.addEventListener("input", updateHeader);
        updateHeader();

        content.append(label, input);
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
            getModule: () => ({ type: "section", args: { title: input.value }, value: "" })
        };
    }
};