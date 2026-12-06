async function verifyDynamicHistoryWorkspace(fixtures) {
    const results = [];
    const area = document.getElementById("agentInputArea");
    const rawInput = document.getElementById("agentRawInput");
    const runButton = document.getElementById("runButton");
    const status = document.getElementById("status");
    const history = window.RunHistory;
    const agentUI = window.AgentUI;

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 10000;

        while (!predicate()) {
            assert(performance.now() < deadline, `${message}\nStatus: ${status.textContent}`);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function historyIds() {
        return [...document.querySelectorAll("[data-history-load]")]
            .map(button => button.dataset.historyLoad).join(",");
    }

    function entryFor(id) {
        const entry = document.querySelector(`[data-history-id="${id}"]`);

        assert(entry, `Missing History entry ${id}.`);

        return entry;
    }

    function loadEntry(id) {
        const button = entryFor(id).querySelector("[data-history-load]");

        assert(button, `Missing History Load button for ${id}.`);

        button.click();
    }

    function field(name) {
        return area.querySelector(`[data-dynamic-argument="${name}"]`);
    }

    function verifyHistoricalForm() {
        const message = field("message");
        const count = field("count");
        const enabled = field("enabled");
        const payload = area.querySelector("[data-dynamic-payload]");
        const countInclude = area.querySelector('[data-dynamic-include="count"]');

        assert(message && count && enabled && payload && countInclude,
            "Historical schema did not restore its expected fields.");

        equal(message.value, "original message", "Historical argument changed.");
        equal(count.value, "3", "Historical default was replaced.");
        equal(countInclude.checked, false, "Historical omitted integer became explicit.");
        equal(enabled.value, "", "Historical omitted boolean became explicit.");
        equal(field("extra"), null, "A newer schema field appeared in the historical editor.");

        equal(window.LineEditor.getValue(payload),
            "  first\r\nsecond\n世界  ", "Historical payload or line endings changed.");

        equal(window.LineEditor.getValue(rawInput), fixtures.source,
            "Historical physical source changed.");

        equal(agentUI.getChanges().length, 0,
            "Restoring History produced unintended edits.");
    }

    for (const presentation of ["tools", "grid"]) {
        const modules = JSON.parse(JSON.stringify(fixtures.modules));
        const moduleIndex = modules.findIndex(module => module.dynamicTool === true);

        assert(moduleIndex >= 0, "Missing historical dynamic module.");

        const invocations = [...window.AgentExecutionIdentity.enumerate(modules)];
        const section = invocations.find(item => item.kind === "section");
        const tool = invocations.find(item => item.kind === "tool");

        assert(section && tool, "Missing historical execution identities.");

        // Record a historical execution using the actual History model.
        // This is a presentation fixture, not a real extension execution.
        const id = history.start({
            mode: "agent",
            input: modules,
            inputSource: { prefix: "", raw: fixtures.source, suffix: "" },
            effectiveSource: fixtures.source,
            inputView: presentation,
            selectedModule: moduleIndex
        });

        history.handleEvent({
            event: "section-start", sectionId: section.id
        });

        history.handleEvent({
            event: "tool-start", sectionId: section.id, toolId: tool.id
        });

        history.handleEvent({
            event: "tool-end", sectionId: section.id, toolId: tool.id, status: "done"
        });

        history.handleEvent({
            event: "section-end", sectionId: section.id, status: "done"
        });

        history.finish({ code: 0, signal: null });

        // Mutate the caller's original objects after recording History.
        // The retained entry must have its own detached schema.
        const changedDefinition = modules[moduleIndex].dynamicDefinition;

        changedDefinition.arguments.find(item => item.name === "count").default = 777;
        changedDefinition.arguments.push({ name: "extra", type: "string", required: false });
        modules[moduleIndex].args.message = "modified after recording";

        loadEntry(id);

        await until(() => field("message") !== null
            && status.textContent.includes("Loaded agent history"),
        `History did not restore its ${presentation} editor.`);

        verifyHistoricalForm();

        const navigation = entryFor(id).querySelector(
            `[data-history-navigate][data-history-node="${tool.id}"]`
        );

        assert(navigation, "Missing historical dynamic invocation navigation.");

        navigation.click();

        equal(navigation.dataset.navigationSelected, "true",
            "Historical invocation navigation did not succeed.");

        equal(agentUI.getChanges().length, 0,
            "Historical navigation modified the invocation.");

        // The harness's ordinary parser has no selected dynamic tools.
        // Clicking Run must therefore reject this restored invocation
        // before any new execution or History entry is created.
        const beforeIds = historyIds();
        const previousStatus = status.textContent;

        assert(!runButton.disabled, "Historical Run control was unexpectedly disabled.");

        runButton.click();

        // Run reports parser rejection through the generic Agent syntax
        // error status. The main-process harness independently verifies
        // that the exact source was reparsed and execution never started.
        await until(() => status.textContent !== previousStatus
            && status.textContent.trim() === "Agent syntax error",
        "Historical Run did not report current-registry rejection.");

        equal(historyIds(), beforeIds,
            "Rejected historical execution created or removed a History entry.");

        equal(window.LineEditor.getValue(rawInput), fixtures.source,
            "Rejected execution changed historical source.");

        loadEntry(id);

        await until(() => field("message") !== null
            && status.textContent.includes("Loaded agent history"),
        "Original History entry could not be restored after rejection.");

        verifyHistoricalForm();

        results.push(`Dynamic ${presentation} History restores detached schemas and rejects unavailable execution`);
    }

    return results;
}

module.exports = { verifyDynamicHistoryWorkspace };