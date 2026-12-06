window.AgentToolUI.extensions = {
    render(module) {
        const originalArgs = module.args ?? {};
        const originalAction = originalArgs.action ?? "list";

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

        function title(text) {
            return Object.assign(document.createElement("div"), {
                className: "agent-module-title", textContent: text
            });
        }

        const selector = document.createElement("select");
        selector.className = "agent-tool-path";
        selector.setAttribute("aria-label", "Extension action");

        const actions = [
            ["list", "List extensions"],
            ["create-tool", "Create starter tool"],
            ["validate-tool", "Validate tool"],
            ["list-skills", "List skills"],
            ["search-skills", "Search skills"],
            ["get-skill", "Retrieve skill"]
        ];

        for (const [value, label] of actions) {
            const option = document.createElement("option");

            option.value = value;
            option.textContent = label;
            selector.append(option);
        }

        selector.value = originalAction;

        const idTitle = title("Tool ID");
        const idInput = document.createElement("input");

        idInput.className = "agent-tool-path";
        idInput.value = originalArgs.id ?? "";
        idInput.placeholder = "example-tool";
        idInput.setAttribute("aria-label", "Tool ID");

        const rootTitle = title("Expected Tools root");
        const rootInput = document.createElement("input");

        rootInput.className = "agent-tool-path";
        rootInput.value = originalArgs.expectedRoot ?? "";
        rootInput.placeholder = "Absolute configured Tools root";
        rootInput.setAttribute("aria-label", "Expected Tools root");

        const skillFields = Object.fromEntries([
            ["query", "Skill search query", ""],
            ["lod", "Skill detail level", "2"],
            ["offset", "Skill page offset", ""],
            ["limit", "Skill page limit", ""]
        ].map(([key, label, fallback]) => {
            const input = document.createElement("input");
            input.className = "agent-tool-path";
            input.value = String(originalArgs[key] ?? fallback);
            input.setAttribute("aria-label", label);
            input.placeholder = key === "lod" ? "0, 1 or 2" : key === "limit" ? "Default: 20" : key === "offset" ? "Default: 0" : "Search ID and LOD2";
            return [key, { input, title: title(label) }];
        }));

        const description = title("");

        function updateAction() {
            const action = selector.value;
            const needsId = ["create-tool", "validate-tool", "get-skill"].includes(action);
            const needsRoot = action === "create-tool";

            idTitle.hidden = idInput.hidden = !needsId;
            rootTitle.hidden = rootInput.hidden = !needsRoot;

            idInput.disabled = !needsId;
            rootInput.disabled = !needsRoot;

            idTitle.textContent = action === "get-skill" ? "Skill ID" : "Tool ID";
            idInput.setAttribute("aria-label", idTitle.textContent);
            idInput.placeholder = action === "get-skill" ? "example-skill" : "example-tool";
            const paged = action === "list-skills" || action === "search-skills";
            for (const [key, field] of Object.entries(skillFields)) {
                const visible = key === "query" ? action === "search-skills" : key === "lod" ? action === "get-skill" : paged;
                field.title.hidden = field.input.hidden = !visible;
                field.input.disabled = !visible;
            }

            header.textContent = `--- extensions - ${action} ---`;

            if (action === "create-tool") {
                description.textContent = "Creates a starter bundle without granting root access or execution approval.";
            } else if (action === "validate-tool") {
                description.textContent = "Validates the current definition without executing the implementation.";
            } else if (action === "list-skills") {
                description.textContent = "Lists a bounded page of compact LOD2 descriptions.";
            } else if (action === "search-skills") {
                description.textContent = "Searches skill IDs and LOD2 descriptions without loading full instructions.";
            } else if (action === "get-skill") {
                description.textContent = "Retrieves the requested detail level: 2 compact, 1 intermediate, or 0 complete.";
            } else {
                description.textContent = "Lists configured extension locations and discovered tool candidates.";
            }
        }

        selector.addEventListener("change", updateAction);
        updateAction();

        content.append(
            title("Action"), selector,
            idTitle, idInput,
            rootTitle, rootInput,
            ...Object.values(skillFields).flatMap(field => [field.title, field.input]),
            description
        );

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

        return {
            element,
            getModule() {
                const args = { ...originalArgs };
                const action = selector.value;

                // Preserve an originally omitted default action.
                // Merely opening an existing invocation must not edit it.
                if (action === "list" && !Object.hasOwn(originalArgs, "action")) {
                    delete args.action;
                } else {
                    args.action = action;
                }

                if (!["create-tool", "validate-tool", "get-skill"].includes(action)) {
                    delete args.id;
                } else {
                    args.id = idInput.value;
                }

                if (action === "create-tool") {
                    args.expectedRoot = rootInput.value;
                } else {
                    delete args.expectedRoot;
                }

                for (const [key, field] of Object.entries(skillFields)) {
                    if (field.input.disabled || (["offset", "limit"].includes(key) && field.input.value === "")) {
                        delete args[key];
                    } else {
                        // Preserve the original argument type for unchanged rendered forms.
                        args[key] = Object.hasOwn(originalArgs, key) && String(originalArgs[key]) === field.input.value
                            ? originalArgs[key] : field.input.value;
                    }
                }
                return { type: "extensions", args, value: "" };
            }
        };
    }
};