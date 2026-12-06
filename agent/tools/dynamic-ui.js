(() => {
    function createElement(tag, className, text) {
        const element = document.createElement(tag);

        element.className = className;

        if (text !== undefined) element.textContent = text;

        return element;
    }

    function describeArgument(argument) {
        const details = [argument.type, argument.required ? "required" : "optional"];

        if (Object.hasOwn(argument, "default")) {
            details.push(`default: ${JSON.stringify(argument.default)}`);
        }

        return `${argument.name} (${details.join(", ")})`;
    }

    function renderArgument(argument, originalArgs) {
        const element = createElement("div", "agent-dynamic-argument");
        const supplied = Object.hasOwn(originalArgs, argument.name);
        const defaultValue = Object.hasOwn(argument, "default") ? String(argument.default) : "";
        const originalValue = supplied ? originalArgs[argument.name] : defaultValue;

        element.append(createElement("div", "agent-module-title", describeArgument(argument)));

        if (argument.description) {
            element.append(createElement("div", "agent-module-title", argument.description));
        }

        if (argument.type === "boolean") {
            const selector = createElement("select", "agent-tool-path");

            selector.setAttribute("aria-label", argument.name);
            selector.dataset.dynamicArgument = argument.name;

            const choices = [
                ...(!argument.required ? [["", "Omitted"]] : []),
                ["true", "True"],
                ["false", "False"]
            ];

            for (const [value, label] of choices) {
                const option = createElement("option", "", label);

                option.value = value;
                selector.append(option);
            }

            selector.value = supplied ? originalValue : "";

            element.append(selector);

            return {
                element,
                getValue() {
                    return selector.value === "" ? undefined : selector.value;
                }
            };
        }

        if (argument.type !== "string" && argument.type !== "integer") {
            throw new Error(`Unsupported dynamic argument type: ${argument.type}`);
        }

        const input = createElement("input", "agent-tool-path");

        input.type = "text";
        input.value = originalValue;
        input.spellcheck = false;
        input.setAttribute("aria-label", argument.name);
        input.dataset.dynamicArgument = argument.name;

        if (argument.type === "integer") {
            // Keep the original decimal representation. Number inputs
            // can normalize or discard valid invocation text.
            input.inputMode = "numeric";
        }

        if (Object.hasOwn(argument, "default")) {
            input.placeholder = `Default: ${JSON.stringify(argument.default)}`;
        }

        let include = null;

        if (!argument.required) {
            const label = createElement("label", "agent-tool-checkbox");

            include = createElement("input", "");
            include.type = "checkbox";
            include.checked = supplied;
            include.setAttribute("aria-label", `Supply ${argument.name} explicitly`);
            include.dataset.dynamicInclude = argument.name;

            label.append(include, document.createTextNode(` Supply ${argument.name} explicitly`));

            function updatePresence() {
                input.disabled = !include.checked;
            }

            include.addEventListener("change", updatePresence);
            updatePresence();

            element.append(label);
        }

        element.append(input);

        return {
            element,
            getValue() {
                return include && !include.checked ? undefined : input.value;
            }
        };
    }

    function render(module) {
        const definition = module.dynamicDefinition;

        if (module.dynamicTool !== true || !definition || !Array.isArray(definition.arguments)
            || definition.payload !== module.payloadMode
            || !["none", "text"].includes(definition.payload)) {
            throw new Error("Missing or inconsistent dynamic tool definition. Return to Raw and reparse.");
        }

        const originalArgs = module.args ?? {};
        const element = createElement("div", "agent-module agent-text-module");
        const header = createElement("div", "agent-module-header", `--- ${module.type} ---`);
        const content = createElement("div", "agent-module-content");

        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        content.hidden = true;

        // Treat all bundle-provided descriptions as text, never markup.
        content.append(createElement("div", "agent-module-title", definition.description));

        const fields = definition.arguments.map(argument => ({
            name: argument.name,
            ...renderArgument(argument, originalArgs)
        }));

        for (const field of fields) content.append(field.element);

        if (!fields.length) {
            content.append(createElement("div", "agent-module-title", "No arguments."));
        }

        let textarea = null;

        if (definition.payload === "text") {
            textarea = createElement("textarea", "agent-module-editor");
            textarea.value = module.value ?? "";
            textarea.spellcheck = false;
            textarea.setAttribute("aria-label", "Text payload");
            textarea.dataset.dynamicPayload = "true";

            content.append(createElement("div", "agent-module-title", "Text payload"), textarea);

            window.LineEditor.attach(textarea, { source: module.value ?? "" });
        }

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

                for (const field of fields) {
                    const value = field.getValue();

                    if (value === undefined) delete args[field.name];
                    else args[field.name] = value;
                }

                return {
                    type: module.type,
                    args,
                    value: textarea ? window.LineEditor.getValue(textarea) : module.value
                };
            }
        };
    }

    window.AgentDynamicToolUI = Object.freeze({ render });
})();