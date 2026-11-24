window.AgentToolUI.section = {
    render(module) {
        const args = module.args ?? {};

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

        function addField(label, input) {
            const title = document.createElement("div");
            title.className = "agent-module-title";
            title.textContent = label;

            content.append(title, input);

            return input;
        }

        function textField(name, label) {
            const input = document.createElement("input");
            input.className = "agent-tool-path";
            input.name = name;
            input.value = args[name] ?? "";

            return addField(label, input);
        }

        function numberField(name, label, minimum) {
            const input = document.createElement("input");
            input.className = "agent-tool-path";
            input.name = name;
            input.type = "number";
            input.min = String(minimum);
            input.step = "1";
            input.placeholder = "Unlimited";
            input.value = args[name] === undefined ? "" : String(args[name]);

            return addField(label, input);
        }

        function selectField(name, label, choices, defaultValue) {
            const select = document.createElement("select");
            select.className = "agent-tool-path";
            select.name = name;

            for (const [value, description] of choices) {
                const option = document.createElement("option");
                option.value = value;
                option.textContent = description;
                select.append(option);
            }

            select.value = args[name] ?? defaultValue;

            return addField(label, select);
        }

        const title = textField("title", "Section title");
        const maxOutputChars = numberField("maxOutputChars", "Maximum section output characters", 0);
        const maxLineLength = numberField("maxLineLength", "Maximum line length", 1);
        const timeout = numberField("timeout", "Section timeout (milliseconds)", 1);

        const truncateDirection = selectField("truncateDirection", "Truncation direction", [
            ["end", "Discard end (default)"],
            ["start", "Discard beginning"]
        ], "end");

        const errorPolicy = selectField("error", "Error policy", [
            ["stop", "Stop entire run (default)"],
            ["skip-section", "Skip remaining section"],
            ["continue-next-tool", "Continue with next tool"]
        ], "stop");

        const compressionLabel = document.createElement("label");
        compressionLabel.className = "agent-tool-checkbox";

        const combineLines = document.createElement("input");
        combineLines.type = "checkbox";
        combineLines.name = "combineLines";
        combineLines.checked = args.combineLines === true || args.combineLines === "true";

        compressionLabel.append(combineLines, document.createTextNode("Combine lines"));
        content.append(compressionLabel);

        function updateHeader() {
            header.textContent = `--- section: ${title.value.trim() || "(untitled)"} ---`;
        }

        title.addEventListener("input", updateHeader);
        updateHeader();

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
                type: "section",
                args: {
                    title: title.value,
                    ...(maxOutputChars.value !== "" ? { maxOutputChars: maxOutputChars.value } : {}),
                    ...(maxLineLength.value !== "" ? { maxLineLength: maxLineLength.value } : {}),
                    ...(timeout.value !== "" ? { timeout: timeout.value } : {}),
                    ...(truncateDirection.value !== "end" ? { truncateDirection: truncateDirection.value } : {}),
                    ...(errorPolicy.value !== "stop" ? { error: errorPolicy.value } : {}),
                    ...(combineLines.checked ? { combineLines: true } : {})
                },
                value: ""
            })
        };
    }
};