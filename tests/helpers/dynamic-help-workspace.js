function verifyDynamicHelpWorkspace(fixtures) {
    const results = [];
    const area = document.getElementById("agentInputArea");
    const agentUI = window.AgentUI;

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    function selector() {
        const element = area.querySelector('select[aria-label="Documentation topic"]');

        assert(element, "Missing documentation selector.");

        return element;
    }

    function findOption(element, text) {
        return [...element.options].find(option => option.textContent === text);
    }

    function change(element, value) {
        element.value = value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const helpIndex = fixtures.helpModules.findIndex(module => module.type === "help");
    const moduleIndex = fixtures.modules.findIndex(module => module.dynamicTool === true);
    let helpSource = null;

    agentUI.setProtocolMode("agent");

    for (const presentation of ["tools", "grid"]) {
        agentUI.loadModules(fixtures.helpModules, presentation, helpIndex);

        const element = selector();
        const option = findOption(element, "example-tool");

        assert(option, `Missing selected dynamic documentation in ${presentation}.`);
        assert(findOption(element, "read"), "Built-in Help disappeared.");
        assert(findOption(element, "section (documentation topic)"), "Documentation-only topic disappeared.");

        equal(agentUI.getChanges().length, 0, "Opening Help changed the invocation.");

        change(element, option.value);

        const changes = agentUI.getChanges();

        equal(changes.length, 1, "Selecting a dynamic tool did not produce exactly one edit.");
        equal(changes[0].updated.args.tool, "example-tool", "Incorrect dynamic documentation argument.");

        const edited = window.AgentSource.applyChanges({
            prefix: "", raw: fixtures.helpSource, suffix: ""
        }, changes);

        if (helpSource === null) helpSource = edited.raw;
        else equal(edited.raw, helpSource, "Tools and Grid produced different Help invocations.");

        agentUI.loadModules(fixtures.selectedHelpModules, presentation, helpIndex);

        equal(selector().selectedOptions[0].textContent, "example-tool",
            "Previously selected dynamic documentation was not retained.");

        equal(agentUI.rebaseModules(fixtures.unavailableHelpModules, presentation), false,
            "Removed documentation incorrectly reused the previous Help editor.");

        equal(selector().selectedOptions[0].textContent, 'Unknown: "example-tool"',
            "Unavailable documentation was silently replaced.");

        equal(agentUI.getChanges().length, 0,
            "Registry refresh modified the original Help invocation.");

        agentUI.loadModules(fixtures.helpModules, presentation, helpIndex);

        equal(agentUI.rebaseModules(fixtures.removedHelpModules, presentation), false,
            "Removing an unselected documentation choice did not rebuild the editor.");

        assert(!findOption(selector(), "example-tool"),
            "A removed dynamic tool remained selectable.");

        equal(agentUI.getChanges().length, 0, "Help refresh produced unintended edits.");

        agentUI.clear();

        results.push(`Dynamic Help selection and registry refresh preserve source in ${presentation}`);
    }

    const payloadLines = [
        "new first line",
        "`".repeat(3),
        "literal fence inside payload",
        "世界"
    ];

    const payloadCases = [
        {
            name: "mixed endings with initial CRLF",
            source: fixtures.source,
            modules: fixtures.modules,
            expectedEnding: "\r\n"
        },
        {
            name: "LF-only source",
            source: fixtures.lfSource,
            modules: fixtures.lfModules,
            expectedEnding: "\n"
        }
    ];

    const payloadEdits = [];

    for (const fixture of payloadCases) {
        agentUI.loadModules(fixture.modules, "tools", moduleIndex);

        const form = area.querySelector('[data-module-type="example-tool"].agent-module');

        assert(form, `Missing dynamic payload form: ${fixture.name}.`);

        form.querySelector(".agent-module-header").click();

        const textarea = form.querySelector("[data-dynamic-payload]");

        assert(textarea, `Missing dynamic payload textarea: ${fixture.name}.`);

        equal(window.LineEditor.getValue(textarea), fixture.modules[moduleIndex].value,
            `Opening the payload editor changed original line endings: ${fixture.name}.`);

        equal(agentUI.getChanges().length, 0,
            `Opening the payload editor changed source: ${fixture.name}.`);

        // Browser textarea values use LF. LineEditor reconstructs the
        // physical source representation when the document is edited.
        const browserValue = payloadLines.join("\n");
        const expectedPayload = payloadLines.join(fixture.expectedEnding);

        change(textarea, browserValue);

        equal(textarea.value, browserValue,
            `Unexpected browser textarea representation: ${fixture.name}.`);

        const changes = agentUI.getChanges();

        equal(changes.length, 1,
            `Payload editing did not produce one module change: ${fixture.name}.`);

        equal(changes[0].updated.value, expectedPayload,
            `Edited payload or newline convention was not retained: ${fixture.name}.`);

        equal(changes[0].updated.args.message, "original message",
            `Payload editing modified arguments: ${fixture.name}.`);

        const edited = window.AgentSource.applyChanges({
            prefix: "", raw: fixture.source, suffix: ""
        }, changes);

        payloadEdits.push({
            name: fixture.name,
            payloadSource: edited.raw,
            expectedPayload
        });

        agentUI.clear();
    }

    results.push("Dynamic payload editor preserves multiline text, embedded fences and source newline conventions");

    return { results, payloadEdits, helpSource };
}

module.exports = { verifyDynamicHelpWorkspace };