async function verifyLiveAgentWorkspace() {
    const results = [];
    const api = window.copyTerminal;
    const history = window.RunHistory;
    const rawInput = document.getElementById("agentRawInput");
    const diagnostic = document.getElementById("inputDiagnostics");
    const panel = document.getElementById("extensionPanel");
    const groups = document.getElementById("extensionGroups");
    const refresh = document.getElementById("refreshExtensions");
    const status = document.getElementById("extensionStatus");
    const output = document.getElementById("outputText");

    const id = "live-example-tool";
    const fence = "`".repeat(3);
    const source = [
        "@agent-start",
        `~~:${id} message=probe`,
        fence,
        "exact payload",
        fence,
        "@agent-end"
    ].join("\n");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 15000;

        while (!predicate()) {
            assert(performance.now() < deadline,
                `${message}\nMenu: ${status.textContent}\nDiagnostics: ${diagnostic.textContent}`);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function row() {
        return groups.querySelector(`[data-tool-id="${id}"]`);
    }

    function historyIds() {
        return [...document.querySelectorAll("[data-history-load]")]
            .map(button => button.dataset.historyLoad).join(",");
    }

    // Restore a document through the actual History model without
    // granting approval or executing any tool.
    const historyId = history.start({
        mode: "agent",
        input: source,
        inputSource: { prefix: "", raw: source, suffix: "" },
        effectiveSource: source,
        inputView: "raw"
    });

    history.finish({ code: 0, signal: null });

    const load = document.querySelector(`[data-history-load="${historyId}"]`);

    assert(load, "Missing document restoration fixture.");

    load.click();

    equal(window.LineEditor.getValue(rawInput), source, "Source restoration failed.");

    const originalHistory = historyIds();
    const originalOutput = output.value;

    if (panel.open) refresh.click();
    else panel.open = true;

    await until(() => row() && !refresh.disabled && status.dataset.state === "success",
        "Live extension Menu did not discover the test bundle.");

    await until(() => diagnostic.dataset.state === "error",
        "Untrusted tool did not produce a live diagnostic error.");

    equal(row().dataset.trustState, "untrusted", "Discovery granted approval.");

    const untrusted = await api.prepareAgentInput(source);

    equal(untrusted.ok, false, "Untrusted invocation was prepared.");
    equal(Object.hasOwn(untrusted, "preparationId"), false,
        "Untrusted invocation obtained a preparation ticket.");

    async function toggle(label, expectedState) {
        const previous = row();
        const control = [...previous.querySelectorAll("button")]
            .find(button => button.textContent === label);

        assert(control && !control.disabled, `Missing available ${label} control.`);

        control.click();

        await until(() => !refresh.disabled && row() && row() !== previous
            && status.dataset.state === "success", `${label} did not settle.`);

        equal(row().dataset.trustState, expectedState, `${label} produced an incorrect state.`);
    }

    await toggle("Enable", "enabled");

    await until(() => diagnostic.dataset.state === "valid",
        "Approving the tool did not revalidate unchanged Agent source.");

    equal(window.LineEditor.getValue(rawInput), source, "Approval changed the Agent source.");
    equal(historyIds(), originalHistory, "Approval modified History.");
    equal(output.value, originalOutput, "Approval replaced execution output.");

    const parsed = await api.parseAgentInput(source);

    equal(parsed.ok, true, "Approved tool was not recognized by the live parser.");
    assert(parsed.modules.some(module => module.dynamicTool === true && module.type === id),
        "Live parser did not publish the approved dynamic schema.");

    results.push("Registry change notifications revalidate unchanged source after approval");

    const prepared = await api.prepareAgentInput(source);

    equal(prepared.ok, true, "Approved invocation could not be prepared.");
    assert(typeof prepared.preparationId === "string", "Missing execution ticket.");

    const module = prepared.modules.find(item => item.dynamicTool === true);

    assert(module?.dynamicBinding, "Prepared invocation lacks version metadata.");
    equal(module.dynamicBinding.id, id, "Prepared invocation has the wrong binding.");

    const cwd = module.dynamicBinding.root;

    // This isolated Electron fixture uses the actual registry IPC and
    // processor. The test start handler collects the real worker result
    // rather than changing the workspace's execution presentation.
    const execution = await api.start("agent", source, cwd, false, prepared.preparationId);

    equal(execution.ok, true, `Approved worker execution failed: ${execution.error}`);
    equal(execution.exit.code, 0, `Approved worker exited unsuccessfully: ${execution.output}`);
    assert(execution.output.includes("LIVE_EXECUTION:probe:3:exact payload"),
        `Unexpected worker output: ${execution.output}`);

    const replay = await api.start("agent", source, cwd, false, prepared.preparationId);

    equal(replay.ok, false, "A consumed preparation ticket could be replayed.");
    equal(replay.code, "AGENT_PREPARATION_STALE", "Replay was not rejected by the ticket boundary.");

    results.push("Real Electron preload preparation executes an approved staged worker and rejects ticket replay");

    const beforeDisable = await api.prepareAgentInput(source);

    equal(beforeDisable.ok, true, "Could not capture pre-disable preparation.");

    await toggle("Disable", "disabled");

    await until(() => diagnostic.dataset.state === "error",
        "Disabling the tool did not revalidate unchanged Agent source.");

    const stale = await api.start("agent", source, cwd, false, beforeDisable.preparationId);

    equal(stale.ok, false, "A pre-disable preparation remained executable.");
    equal(stale.code, "AGENT_PREPARATION_STALE", "Disabled preparation had the wrong rejection.");

    equal((await api.parseAgentInput(source)).ok, false, "Disabled tool remained recognized.");
    equal((await api.prepareAgentInput(source)).ok, false, "Disabled tool remained preparable.");

    equal(window.LineEditor.getValue(rawInput), source, "Disable changed the Agent source.");
    equal(historyIds(), originalHistory, "Registry refresh changed History.");
    equal(output.value, originalOutput, "Registry refresh changed execution output.");

    results.push("Disable removes live parser capability and invalidates earlier preparation without changing the workspace");

    panel.open = false;

    return results;
}

module.exports = { verifyLiveAgentWorkspace };