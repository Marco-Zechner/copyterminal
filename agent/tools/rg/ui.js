window.AgentToolUI.rg = {
    render(module) {
        const args = module.args ?? {};
        const element = document.createElement("div");
        element.className = "agent-module";

        const header = document.createElement("div");
        header.className = "agent-module-header";
        header.textContent = "--- rg ---";
        header.setAttribute("role", "button");
        header.setAttribute("tabindex", "0");
        header.setAttribute("aria-expanded", "false");

        const content = document.createElement("div");
        content.className = "agent-module-content";
        content.hidden = true;

        function label(text, control) {
            const wrapper = document.createElement("label");
            wrapper.className = "agent-module-title";
            wrapper.append(document.createTextNode(text), control);
            return wrapper;
        }

        function input(name, fallback, placeholder, type = "text") {
            const control = document.createElement("input");
            control.className = "agent-tool-path";
            control.type = type;
            control.name = name;
            control.value = args[name] ?? fallback;
            control.placeholder = placeholder;
            control.spellcheck = false;

            return control;
        }

        function checkbox(name, fallback, text) {
            const control = document.createElement("input");
            control.className = "agent-tool-checkbox-input";
            control.type = "checkbox";
            control.name = name;
            control.checked = args[name] === undefined
                ? fallback : args[name] === true || args[name] === "true";

            const wrapper = document.createElement("label");
            wrapper.className = "agent-tool-checkbox";
            wrapper.append(control, document.createTextNode(` ${text}`));

            return { control, wrapper };
        }

        const pathInput = input("path", "", "Required file or directory");
        const patternInput = input("pattern", "", "Required search pattern");
        const globsInput = input("globs", "[]", '["*.h","*.cpp"]');
        const contextInput = input("context", "0", "Context lines", "number");

        function updateHeader() {
            const pattern = patternInput.value;
            const preview = pattern.length > 100 ? pattern.slice(0, 100) + "…" : pattern;
            header.textContent = pattern ? `--- rg - ${preview} ---` : "--- rg ---";
        }

        patternInput.addEventListener("input", updateHeader);
        updateHeader();

        pathInput.required = true;
        patternInput.required = true;
        contextInput.min = "0";
        contextInput.max = "1000";
        contextInput.step = "1";

        const caseSensitive = checkbox("caseSensitive", true, "Case-sensitive");
        const fixedStrings = checkbox("fixedStrings", false, "Fixed strings");
        const hidden = checkbox("hidden", false, "Include hidden paths");
        const noIgnore = checkbox("noIgnore", false, "Disable ignore rules");

        const notice = document.createElement("div");
        notice.className = "agent-module-title";
        notice.textContent = "Filesystem search only. Standard input is unavailable.";

        content.append(
            label("Path (required)", pathInput),
            label("Pattern (required)", patternInput),
            label("Filename globs (JSON array)", globsInput),
            label("Context lines", contextInput),
            caseSensitive.wrapper, fixedStrings.wrapper,
            hidden.wrapper, noIgnore.wrapper, notice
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
            getModule: () => ({
                type: "rg",
                args: {
                    path: pathInput.value,
                    pattern: patternInput.value,
                    globs: globsInput.value,
                    context: contextInput.value,
                    caseSensitive: caseSensitive.control.checked,
                    fixedStrings: fixedStrings.control.checked,
                    hidden: hidden.control.checked,
                    noIgnore: noIgnore.control.checked
                },
                value: ""
            })
        };
    }
};