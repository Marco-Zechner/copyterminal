async function verifyDynamicToolWorkspace(fixtures) {
    const results = [];
    const area = document.getElementById("agentInputArea");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    function findField(name) {
        return area.querySelector(`[data-dynamic-argument="${name}"]`);
    }

    function findInclusion(name) {
        return area.querySelector(`[data-dynamic-include="${name}"]`);
    }

    function change(element, value) {
        element.value = value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function include(element, checked) {
        element.checked = checked;
        element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const { source, modules, refreshedModules, noPayloadModules } = fixtures;
    const moduleIndex = modules.findIndex(module => module.dynamicTool === true);

    assert(moduleIndex >= 0, "Missing dynamic test module.");

    const original = modules[moduleIndex];
    const parts = { prefix: "", raw: source, suffix: "" };
    const returnedEdits = [];

    window.AgentUI.setProtocolMode("agent");

    for (const presentation of ["tools", "grid"]) {
        window.AgentUI.loadModules(modules, presentation, moduleIndex);

        const form = area.querySelector('[data-module-type="example-tool"].agent-module');

        assert(form, `Missing dynamic editor in ${presentation}.`);

        if (presentation === "tools") {
            form.querySelector(".agent-module-header").click();
        }

        const message = findField("message");
        const note = findField("note");
        const count = findField("count");
        const enabled = findField("enabled");
        const noteInclude = findInclusion("note");
        const countInclude = findInclusion("count");
        const payload = area.querySelector("[data-dynamic-payload]");

        assert(message && note && count && enabled && noteInclude && countInclude && payload,
            `Missing schema-generated fields in ${presentation}.`);

        equal(message.value, original.args.message, "Required string changed.");
        equal(noteInclude.checked, false, "Optional note was unexpectedly supplied.");
        equal(note.disabled, true, "Omitted note is editable.");
        equal(countInclude.checked, false, "Default integer was unexpectedly supplied.");
        equal(count.value, "3", "Default integer is not displayed.");
        equal(count.disabled, true, "Omitted integer is editable.");
        equal(enabled.value, "", "Omitted boolean was converted to an explicit value.");
        equal(window.LineEditor.getValue(payload), original.value, "Payload changed during rendering.");
        equal(window.AgentUI.getChanges().length, 0, "Opening dynamic form changed the source.");

        change(message, "new message");
        include(noteInclude, true);
        change(note, "");
        include(countInclude, true);
        change(count, "-0");
        change(enabled, "false");

        const changes = window.AgentUI.getChanges();

        equal(changes.length, 1, "Expected exactly one changed dynamic module.");

        const args = changes[0].updated.args;

        equal(args.message, "new message", "Required string edit lost.");
        equal(args.note, "", "Explicit empty optional string lost.");
        equal(args.count, "-0", "Raw integer representation lost.");
        equal(args.enabled, "false", "Explicit false was converted or omitted.");

        const edited = window.AgentSource.applyChanges(parts, changes);

        returnedEdits.push({ presentation, source: edited.raw });

        include(noteInclude, false);
        include(countInclude, false);
        change(enabled, "");
        change(message, original.args.message);

        equal(window.AgentUI.getChanges().length, 0, "Restoring omitted arguments did not restore the original state.");

        const opposite = presentation === "tools" ? "grid" : "tools";

        equal(window.AgentUI.setPresentation(opposite), true, "Dynamic presentation switch failed.");
        equal(window.AgentUI.getChanges().length, 0, "Changing presentation edited the source.");

        equal(window.AgentUI.rebaseModules(refreshedModules, presentation), false,
            "A changed definition incorrectly reused the old editor.");

        const refreshedCount = findField("count");

        assert(refreshedCount, "Refreshed definition did not produce an editor.");
        equal(refreshedCount.value, "9", "Editor retained a stale default.");

        const newField = findField("extra");

        assert(newField, "New schema argument is missing after rebase.");
        equal(window.AgentUI.getChanges().length, 0, "Schema refresh inserted new arguments.");

        window.AgentUI.clear();

        results.push(`Dynamic editor preserves argument presence and rebuilds changed schemas in ${presentation}`);
    }

    const noPayloadIndex = noPayloadModules.findIndex(module => module.dynamicTool === true);

    window.AgentUI.loadModules(noPayloadModules, "tools", noPayloadIndex);

    assert(!area.querySelector("[data-dynamic-payload]"), "A no-payload tool rendered a payload editor.");
    equal(window.AgentUI.getChanges().length, 0, "No-payload tool was modified during rendering.");

    window.AgentUI.clear();

    results.push("Dynamic no-payload editor preserves the invocation without adding a fence");

    window.AgentUI.setProtocolMode("hotfix");

    try {
        let rejected = false;

        try {
            window.AgentUI.loadModules(modules, "tools", moduleIndex);
        } catch (error) {
            rejected = /Dynamic tools are not supported in Hotfix/.test(error.message);
        }

        assert(rejected, "Hotfix accepted a dynamic tool module.");
    } finally {
        window.AgentUI.setProtocolMode("agent");
        window.AgentUI.clear();
    }

    results.push("Hotfix rejects dynamic tool rendering");

    return { results, returnedEdits };
}

module.exports = { verifyDynamicToolWorkspace };