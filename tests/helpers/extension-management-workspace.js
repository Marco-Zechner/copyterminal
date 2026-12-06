async function verifyExtensionManagementWorkspace() {
    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    const results = [];
    const source = ["@agent-" + "start", "~~:extensions", "@agent-" + "end"].join("\n");

    const parsed = await window.copyTerminal.parseAgentInput(source);

    assert(parsed.ok, parsed.error || "Management invocation did not parse.");

    const moduleIndex = parsed.modules.findIndex(module => module.type === "extensions");

    assert(moduleIndex >= 0, "Missing management module.");

    const parts = { prefix: "", raw: source, suffix: "" };

    for (const presentation of ["tools", "grid"]) {
        window.AgentUI.loadModules(parsed.modules, presentation, moduleIndex);

        const area = document.getElementById("agentInputArea");
        const selector = '[data-module-type="extensions"]';

        assert(area.querySelector(selector), `Missing management editor in ${presentation}.`);

        // Grid can contain both a compact tile and its selected editor.
        // Locate the actual fields instead of assuming the first module
        // container is the expanded editor.
        const action = area.querySelector(`${selector} select[aria-label="Extension action"]`);
        const id = area.querySelector(`${selector} input[aria-label="Tool ID"]`);
        const root = area.querySelector(`${selector} input[aria-label="Expected Tools root"]`);

        assert(action && id && root,
            `Missing management fields in ${presentation}: action=${!!action}, id=${!!id}, root=${!!root}, containers=${area.querySelectorAll(selector).length}.`);

        equal(action.value, "list", "Incorrect default management action.");
        equal(id.hidden, true, "Listing must hide the tool ID field.");
        equal(root.hidden, true, "Listing must hide the root field.");
        equal(window.AgentUI.getChanges().length, 0,
            "Opening the default management invocation changed its source.");

        action.value = "create-tool";
        action.dispatchEvent(new Event("change", { bubbles: true }));

        equal(id.hidden, false, "Creation must show the tool ID field.");
        equal(root.hidden, false, "Creation must show the expected root field.");
        equal(id.disabled, false, "Creation must enable the tool ID field.");
        equal(root.disabled, false, "Creation must enable the root field.");

        const expectedRoot = window.copyTerminal.platform === "win32"
            ? "C:\\Example Tools\\Custom Directory"
            : "/tmp/Example Tools/Custom Directory";

        id.value = "example-tool";
        root.value = expectedRoot;

        const creationChanges = window.AgentUI.getChanges();

        equal(creationChanges.length, 1, "Expected exactly one edited management module.");

        const creation = window.AgentSource.applyChanges(parts, creationChanges);
        const creationParsed = await window.copyTerminal.parseAgentInput(creation.raw);

        assert(creationParsed.ok, creationParsed.error || "Edited creation did not parse.");

        const creationModule = creationParsed.modules.find(module => module.type === "extensions");

        equal(creationModule.args.action, "create-tool", "Incorrect creation action.");
        equal(creationModule.args.id, "example-tool", "Incorrect creation ID.");
        equal(creationModule.args.expectedRoot, expectedRoot, "Expected root did not round-trip.");

        action.value = "validate-tool";
        action.dispatchEvent(new Event("change", { bubbles: true }));

        equal(id.hidden, false, "Validation must show the tool ID field.");
        equal(root.hidden, true, "Validation must hide the expected root field.");
        equal(root.disabled, true, "Validation must disable the expected root field.");

        const validation = window.AgentSource.applyChanges(parts, window.AgentUI.getChanges());
        const validationParsed = await window.copyTerminal.parseAgentInput(validation.raw);

        assert(validationParsed.ok, validationParsed.error || "Edited validation did not parse.");

        const validationModule = validationParsed.modules.find(module => module.type === "extensions");

        equal(validationModule.args.action, "validate-tool", "Incorrect validation action.");
        equal(validationModule.args.id, "example-tool", "Validation lost the tool ID.");
        equal(Object.hasOwn(validationModule.args, "expectedRoot"), false,
            "Validation retained an obsolete root argument.");

        action.value = "list";
        action.dispatchEvent(new Event("change", { bubbles: true }));

        equal(window.AgentUI.getChanges().length, 0,
            "Returning to the original default action did not restore the original arguments.");

        equal(id.hidden, true, "Returning to listing must hide the tool ID.");
        equal(root.hidden, true, "Returning to listing must hide the expected root.");

        const field = label => area.querySelector(`${selector} input[aria-label="${label}"]`);
        const query = field("Skill search query");
        const lod = field("Skill detail level");
        const offset = field("Skill page offset");
        const limit = field("Skill page limit");

        assert(query && lod && offset && limit, `Missing Skills fields in ${presentation}.`);

        function selectAction(value) {
            action.value = value;
            action.dispatchEvent(new Event("change", { bubbles: true }));
        }

        function visible(input, expected) {
            equal(input.hidden, !expected, `Incorrect visibility: ${input.getAttribute("aria-label")}`);
            equal(input.disabled, !expected, `Incorrect enabled state: ${input.getAttribute("aria-label")}`);
        }

        async function editedArguments(expectedAction) {
            const edited = window.AgentSource.applyChanges(parts, window.AgentUI.getChanges());
            const reparsed = await window.copyTerminal.parseAgentInput(edited.raw);

            assert(reparsed.ok, reparsed.error || "Edited Skills action failed to parse.");

            const args = reparsed.modules.find(module => module.type === "extensions").args;

            equal(args.action, expectedAction, "Incorrect edited Skills action.");

            return args;
        }

        for (const input of [query, lod, offset, limit]) visible(input, false);

        selectAction("list-skills");

        visible(id, false);
        visible(root, false);
        visible(query, false);
        visible(lod, false);
        visible(offset, true);
        visible(limit, true);

        let args = await editedArguments("list-skills");

        equal(Object.keys(args).length, 1, "Default skill listing added unnecessary arguments.");

        offset.value = "20";
        limit.value = "10";

        args = await editedArguments("list-skills");

        equal(String(args.offset), "20", "Page offset did not round-trip.");
        equal(String(args.limit), "10", "Page limit did not round-trip.");

        selectAction("search-skills");

        visible(query, true);
        visible(lod, false);
        visible(offset, true);
        visible(limit, true);
        visible(id, false);
        visible(root, false);

        query.value = "Git repository";

        args = await editedArguments("search-skills");

        equal(args.query, "Git repository", "Search query did not round-trip.");
        equal(String(args.offset), "20", "Search lost its pagination offset.");
        equal(String(args.limit), "10", "Search lost its page limit.");

        selectAction("get-skill");

        visible(id, true);
        visible(root, false);
        visible(query, false);
        visible(lod, true);
        visible(offset, false);
        visible(limit, false);

        equal(id.getAttribute("aria-label"), "Skill ID", "Skill identity field has the wrong label.");
        equal(lod.value, "2", "New retrieval should initially select compact LOD2.");

        id.value = "github";
        lod.value = "0";

        args = await editedArguments("get-skill");

        equal(args.id, "github", "Skill ID did not round-trip.");
        equal(String(args.lod), "0", "Requested LOD0 did not round-trip.");
        equal(Object.keys(args).sort().join(","), "action,id,lod", "Retrieval retained obsolete arguments.");

        selectAction("list");

        equal(window.AgentUI.getChanges().length, 0, "Returning from Skills to default listing changed source.");

        for (const input of [query, lod, offset, limit, id, root]) visible(input, false);

        // Existing explicit Skills invocations must round-trip without
        // normalizing their argument presence or original source text.
        for (const invocation of [
            '  ~~:extensions   action="list-skills" offset=0 limit=20',
            '~~:extensions action=search-skills query="Git repository"',
            '~~:extensions action=get-skill id=github lod=1'
        ]) {
            const originalSource = ["@agent-" + "start", invocation, "@agent-" + "end"].join("\r\n");
            const original = await window.copyTerminal.parseAgentInput(originalSource);

            assert(original.ok, original.error || "Original Skills invocation failed to parse.");

            const index = original.modules.findIndex(module => module.type === "extensions");

            window.AgentUI.loadModules(original.modules, presentation, index);

            equal(window.AgentUI.getChanges().length, 0, "Opening existing Skills arguments changed source.");
        }

        window.AgentUI.clear();

        results.push(`Extension management editor preserves action-dependent arguments in ${presentation}`);
    }

    return results;
}

module.exports = { verifyExtensionManagementWorkspace };