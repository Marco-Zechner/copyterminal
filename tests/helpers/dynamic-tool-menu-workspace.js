async function verifyDynamicToolMenuWorkspace() {
    const results = [];
    const panel = document.getElementById("extensionPanel");
    const groups = document.getElementById("extensionGroups");
    const refresh = document.getElementById("refreshExtensions");
    const status = document.getElementById("extensionStatus");

    const id = "menu-example-tool";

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
            assert(performance.now() < deadline, `${message}\nStatus: ${status.textContent}`);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function row(toolId = id) {
        return groups.querySelector(`[data-tool-id="${toolId}"]`);
    }

    function button(label) {
        const result = [...row().querySelectorAll("button")]
            .find(node => node.textContent === label);

        assert(result, `Missing ${label} control.`);

        return result;
    }

    function historyIdentity() {
        return [...document.querySelectorAll("[data-history-load]")]
            .map(node => node.dataset.historyLoad).join(",");
    }

    const initialHistory = historyIdentity();
    const initialOutput = document.getElementById("outputText").value;
    const initialRoot = document.getElementById("rootFolder").value;
    const rawInput = document.getElementById("agentRawInput");
    const initialSource = window.LineEditor.getValue(rawInput);

    async function perform(label, expectedState, expectedStatus) {
        const previous = row();
        const control = button(label);

        assert(!control.disabled, `${label} was unexpectedly disabled.`);

        control.click();

        assert(refresh.disabled, "Management operation did not lock refresh.");
        assert([...groups.querySelectorAll("button")].every(node => node.disabled),
            "Management operation left another control enabled.");

        await until(() => !refresh.disabled && row() && row() !== previous
            && status.dataset.state !== "loading", `${label} did not settle.`);

        equal(status.dataset.state, "success", `${label} reported an error.`);
        equal(row().dataset.trustState, expectedState, `${label} published an incorrect trust state.`);
        assert(status.textContent.includes(expectedStatus),
            `${label} did not report its actual outcome: ${status.textContent}`);
    }

    if (panel.open) refresh.click();
    else panel.open = true;

    await until(() => row() && !refresh.disabled && status.dataset.state === "success",
        "Extension Menu did not discover the test bundle.");

    equal(row().dataset.trustState, "untrusted", "Discovery implicitly granted approval.");

    const invalid = row("menu-broken-tool");

    assert(invalid, "Invalid tool row was not displayed.");
    equal(invalid.dataset.trustState, "invalid-definition", "Invalid tool state was incorrect.");
    const repairButtons = [...invalid.querySelectorAll("button")];

    equal(repairButtons.length, 1, "Invalid tool did not acquire exactly one repair control.");
    equal(repairButtons[0].textContent, "Review", "Invalid tool acquired an approval control.");

    repairButtons[0].click();

    const repairDialog = document.getElementById("extensionReviewOutput");
    const repairText = document.getElementById("extensionReviewText");
    const repairTitle = document.getElementById("extensionReviewTitle");
    const repairCopy = document.getElementById("extensionReviewCopy");
    const repairClose = document.getElementById("extensionReviewClose");
    const repairStatus = document.getElementById("extensionReviewStatus");

    await until(() => repairDialog.open && !refresh.disabled
        && status.dataset.state === "success", "Repair Review did not settle.");

    equal(repairTitle.textContent, "Tool Review: menu-broken-tool (repair)", "Wrong repair Review identity.");
    equal(repairText.readOnly, true, "Repair Review prompt is editable.");
    assert(repairText.value.includes("Approval eligibility: none"), "Repair approval limitation missing.");
    assert(repairText.value.includes("invalid-definition"), "Repair validation status missing.");
    assert(repairText.value.includes("FILE \"extension.json\""), "Repair inventory omitted the manifest.");
    assert(!repairText.value.includes("FILE \"index.cjs\""), "Repair inventory invented a missing implementation.");

    repairCopy.click();

    await until(() => !repairCopy.disabled && repairStatus.textContent === "Review prompt copied.",
        "Explicit repair Review copy did not succeed.");

    repairClose.click();

    await until(() => !repairDialog.open && repairText.value === "", "Repair Review did not close.");

    const refreshedInvalid = row("menu-broken-tool");
    equal(refreshedInvalid.dataset.trustState, "invalid-definition", "Repair Review changed trust state.");
    equal(refreshedInvalid.querySelectorAll("button").length, 1, "Repair Review introduced approval controls.");
    equal(refreshedInvalid.querySelector("button").textContent, "Review", "Invalid tool became executable.");

    results.push("Invalid tools display and copy repair Review without acquiring approval capabilities");

    equal(button("Enable").getAttribute("role"), "switch", "Approval toggle is not accessible.");
    equal(button("Enable").getAttribute("aria-checked"), "false", "Initial approval state was incorrect.");

    async function verifyReviewOutput(mode) {
        const dialog = document.getElementById("extensionReviewOutput");
        const title = document.getElementById("extensionReviewTitle");
        const text = document.getElementById("extensionReviewText");
        const copy = document.getElementById("extensionReviewCopy");
        const close = document.getElementById("extensionReviewClose");
        const reviewStatus = document.getElementById("extensionReviewStatus");

        assert(dialog && title && text && copy && close && reviewStatus,
            "Review output controls are missing.");
        equal(dialog.open, true, "Review did not display its generated output.");
        equal(text.readOnly, true, "Review prompt is editable.");
        equal(title.textContent, `Tool Review: ${id} (${mode})`, "Incorrect Review identity.");
        assert(text.value.includes(id), "Review output omitted the tool ID.");
        assert(/Bundle SHA-256: [0-9a-f]{64}/.test(text.value), "Review output omitted the fingerprint.");
        assert(text.value.includes("extension.json"), "Review output omitted the manifest inventory.");
        assert(text.value.includes("index.cjs"), "Review output omitted the implementation inventory.");
        assert(text.value.includes("help.md"), "Review output omitted the Help inventory.");

        copy.click();

        await until(() => !copy.disabled && reviewStatus.textContent === "Review prompt copied.",
            "Explicit Review copy did not report success.");

        close.click();

        await until(() => !dialog.open && text.value === "",
            "Closing Review did not discard displayed output.");
    }

    await perform("Review", "untrusted", "Review prompt copied (security-audit)");
    await verifyReviewOutput("security-audit");

    equal(button("Enable").getAttribute("aria-checked"), "false", "Review granted approval.");

    function verifyBadgeColor(state, expectedColor) {
        const badge = row(id).querySelector(`.extension-badge[data-state="${state}"]`);

        assert(badge, `Missing visual status label: ${state}`);
        equal(getComputedStyle(badge).color, expectedColor, `Incorrect color for ${state}`);
    }

    verifyBadgeColor("definition-ready", "rgb(147, 197, 253)");
    verifyBadgeColor("untrusted", "rgb(251, 191, 36)");

    const invalidBadge = row("menu-broken-tool").querySelector('.extension-badge[data-state="invalid-definition"]');

    assert(invalidBadge, "Missing invalid-definition visual label.");
    equal(getComputedStyle(invalidBadge).color, "rgb(252, 165, 165)", "Invalid definition is not colored red.");

    assert(row(id).classList.contains("extension-entry"), "Missing extension card layout.");

    results.push("Extension Menu displays and copies an untrusted Review without approval");

    await perform("Enable", "untrusted", "Approval cancelled");
    await perform("Enable", "enabled", "Approval saved");

    equal(button("Disable").getAttribute("aria-checked"), "true", "Approved state was not displayed.");
    verifyBadgeColor("enabled", "rgb(134, 239, 172)");

    results.push("Extension Menu respects cancelled confirmation and explicit native approval results");

    await perform("Review", "enabled", "Review prompt copied (improvement)");
    await verifyReviewOutput("improvement");
    await perform("Disable", "disabled", "Approval cleared");

    equal(button("Enable").getAttribute("aria-checked"), "false", "Disable did not clear displayed approval.");

    equal(historyIdentity(), initialHistory, "Tool management changed execution History.");
    equal(document.getElementById("outputText").value, initialOutput, "Tool management replaced execution output.");
    equal(document.getElementById("rootFolder").value, initialRoot, "Tool management changed the project root.");
    equal(window.LineEditor.getValue(rawInput), initialSource, "Tool management changed Agent input.");

    results.push("Trusted Review and Disable preserve the workspace and clear approval through real IPC");

    panel.open = false;

    return results;
}

module.exports = { verifyDynamicToolMenuWorkspace };