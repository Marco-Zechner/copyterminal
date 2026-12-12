async function verifyDefaultRestorationWorkspace() {
    const $ = id => document.getElementById(id);
    const status = $("extensionStatus");
    const refresh = $("refreshExtensions");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    async function waitFor(condition, message) {
        const deadline = Date.now() + 10000;

        while (Date.now() < deadline) {
            if (condition()) return;
            await new Promise(resolve => setTimeout(resolve, 25));
        }

        throw new Error(`${message}; current status: ${status.textContent}`);
    }

    function section(kind) {
        return $("extensionGroups").querySelector(`section[aria-label="${kind}"]`);
    }

    function restoreButton(kind) {
        return [...(section(kind)?.querySelectorAll("button") ?? [])]
            .find(button => button.textContent === "Restore defaults");
    }

    assert(typeof window.copyTerminal.restoreExtensionDefaults === "function",
        "Missing restoration preload bridge.");

    await waitFor(() => !refresh.disabled, "Extension refresh did not settle");

    refresh.click();

    await waitFor(() => !refresh.disabled && status.dataset.state === "success"
        && restoreButton("Skills"), "Could not load real restoration controls");

    assert(!restoreButton("Skills").disabled, "Default Skills restoration is disabled.");
    assert(!restoreButton("Tools"), "Tools must not expose default restoration.");
    assert(restoreButton("Reminders"), "Missing Reminders restoration control.");

    restoreButton("Skills").click();

    await waitFor(() => !refresh.disabled && status.textContent.includes("Default restoration:"),
        "Default Skill installation did not settle");

    assert(status.dataset.state === "success", status.textContent);
    assert(status.textContent.includes("2 installed, 0 existing preserved"), status.textContent);
    assert(section("Skills").textContent.includes("tool-creation"), "Tool Creation Skill missing.");
    assert(section("Skills").textContent.includes("extension-authoring"), "Extension Authoring Skill missing.");

    restoreButton("Skills").click();

    await waitFor(() => !refresh.disabled
        && status.textContent.includes("0 installed, 2 existing preserved"),
        "Repeated restoration did not preserve existing Skills");

    assert(status.dataset.state === "success", status.textContent);

    return ["Default extension restoration uses actual IPC, installs missing Skills and preserves existing bundles"];
}

module.exports = { verifyDefaultRestorationWorkspace };