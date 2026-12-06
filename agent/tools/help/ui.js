window.AgentToolUI.help = {
    render(module, options = {}) {
        const { toolNames: builtInNames, topicNames } = options.mode === "hotfix"
            ? options : window.AgentToolRegistry;

        const toolNames = options.mode === "hotfix"
            ? builtInNames
            : [...builtInNames, ...(module.dynamicHelpNames ?? [])];

        const originalArgs = module.args ?? {};

        const element = document.createElement("div");
        element.className = "agent-module agent-text-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        const selector = document.createElement("select");
        selector.className = "agent-tool-path";
        selector.setAttribute("aria-label", "Documentation topic");

        const choices = [undefined, ...toolNames, ...topicNames];

        const selected = Object.hasOwn(originalArgs, "tool")
            ? originalArgs.tool
            : undefined;

        // Preserve invalid input so opening Tools never silently repairs
        // an unknown documentation name.
        if (!choices.includes(selected)) choices.push(selected);

        choices.forEach((name, index) => {
            const option = document.createElement("option");
            option.value = String(index);

            if (index === 0) {
                option.textContent = "List available tools";
            } else if (topicNames.includes(name)) {
                option.textContent = `${name} (documentation topic)`;
            } else if (toolNames.includes(name)) {
                option.textContent = name;
            } else {
                option.textContent = `Unknown: ${JSON.stringify(name)}`;
            }

            selector.append(option);
        });

        selector.value = String(choices.indexOf(selected));

        function updateHeader() {
            const name = choices[Number(selector.value)];

            header.textContent = name === undefined
                ? "--- help - List tools ---"
                : `--- help - ${name} ---`;
        }

        selector.addEventListener("change", updateHeader);
        updateHeader();

        content.append(
            Object.assign(document.createElement("div"), {
                className: "agent-module-title",
                textContent: "Documentation"
            }),
            selector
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
            getModule() {
                const args = { ...originalArgs };
                const name = choices[Number(selector.value)];

                if (name === undefined) delete args.tool;
                else args.tool = name;

                return { type: "help", args, value: "" };
            }
        };
    }
};