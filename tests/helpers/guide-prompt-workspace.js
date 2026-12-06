async function verifyGuidePromptWorkspace() {
    const $ = id => document.getElementById(id);
    const results = [];
    const button = $("guidePromptButton");
    const find = $("workspaceFindButton");
    const status = $("status");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function waitFor(predicate, message) {
        const deadline = Date.now() + 5000;

        while (!predicate()) {
            if (Date.now() >= deadline) throw new Error(message);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function snapshot() {
        const main = $("workspace");

        return JSON.stringify({
            root: $("rootFolder").value,
            workspaceText: main.innerText,
            fields: [...main.querySelectorAll("input, textarea, select")].map(field => ({
                id: field.id,
                value: field.value,
                checked: field.checked,
                disabled: field.disabled,
                hidden: field.hidden
            })),
            modes: ["shellMode", "agentMode", "hotfixMode", "rawInputMode", "toolsInputMode", "gridInputMode"]
                .map(id => ({
                    id,
                    pressed: $(id).getAttribute("aria-pressed"),
                    disabled: $(id).disabled
                })),
            find: {
                hidden: $("workspaceFindPanel").hidden,
                expanded: find.getAttribute("aria-expanded"),
                query: $("workspaceFindQuery").value,
                target: $("workspaceFindTarget").value,
                scope: $("workspaceFindScope").value,
                replacement: $("workspaceFindReplacement").value
            }
        });
    }

    assert(button, "Missing Guide Prompt toolbar button.");
    equal(button.textContent, "Guide Prompt", "Incorrect Guide Prompt label.");
    equal(find.nextElementSibling, button, "Guide Prompt must appear immediately beside Find.");

    const before = snapshot();

    button.click();

    await waitFor(() => !button.disabled &&
        status.textContent === "Guide prompt copied to clipboard",
        "Guide Prompt did not report successful completion.");

    equal(status.dataset.state, "success", "Missing successful clipboard feedback.");
    equal(snapshot(), before, "Guide Prompt modified workspace state.");

    results.push("Guide Prompt copies directly and preserves workspace, root and Find state");

    button.click();

    await waitFor(() => !button.disabled &&
        status.textContent.startsWith("Guide prompt copy failed:"),
        "Guide Prompt did not report the clipboard failure.");

    equal(status.dataset.state, "error", "Clipboard failure incorrectly reported success.");
    assert(status.textContent.includes("Fixture clipboard busy."), "Clipboard error detail was lost.");
    equal(snapshot(), before, "Failed Guide Prompt copy modified workspace state.");

    results.push("Guide Prompt reports clipboard failure and restores its button");

    return results;
}

module.exports = { verifyGuidePromptWorkspace };