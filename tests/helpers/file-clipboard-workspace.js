async function verifyFileClipboardWorkspace() {
    const $ = id => document.getElementById(id);
    const results = [];
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const button = $("copyFileButton");
    const showButton = $("showFileButton");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 5000;

        while (!predicate()) {
            if (performance.now() >= deadline) throw new Error(message);

            await sleep(20);
        }
    }

    function registration(id, name) {
        return {
            id: `clipboard-test-${id}`,
            name,
            path: `C:/clipboard-fixture/${name}`,
            size: 186,
            sha256: "a".repeat(64)
        };
    }

    const first = registration("first", "first archive.zip");
    const second = registration("second", "second image.png");
    const invalid = registration("failure", "changed archive.zip");

    async function addHistory(file, mode = "agent") {
        const source = mode === "agent"
            ? ['@agent-start', '~~:echo clipboard-history-fixture', '@agent-end'].join("\n")
            : 'Write-Output "clipboard-history-fixture"';

        const parsed = mode === "agent" ? await window.copyTerminal.parseAgentInput(source) : null;

        if (parsed) assert(parsed.ok, parsed.error || "Unable to parse fixture.");

        const id = window.RunHistory.start({
            mode,
            input: parsed ? parsed.modules : source,
            inputSource: { prefix: "", raw: source, suffix: "" },
            outputSource: { prefix: "", suffix: "" },
            effectiveSource: source,
            cwd: "C:/clipboard-fixture",
            inputView: "raw",
            outputView: "processed"
        });

        if (file) {
            assert(window.RunHistory.setFileRegistration(file),
                "History did not accept valid registration metadata.");

            equal(window.RunHistory.getFileRegistration(id), null,
                "Running entries must not expose registrations.");
        }

        window.RunHistory.appendOutput("Clipboard fixture output.\r\n");
        window.RunHistory.finish({ code: 0, signal: null });

        return id;
    }

    function loadHistory(id) {
        const load = document.querySelector(`[data-history-load="${id}"]`);

        assert(load, `Missing History entry ${id}`);

        load.click();
    }

    assert(button, "Missing Copy file button.");
    assert(button.disabled, "Copy file must start disabled.");
    assert(showButton, "Missing Show file button.");
    assert(showButton.disabled, "Show file must start disabled.");
    equal(button.nextElementSibling, showButton, "Show file must be beside Copy file.");

    const firstId = await addHistory(first);

    loadHistory(firstId);

    await until(() => !button.disabled, "Loading a registered file did not enable Copy file.");

    equal(button.dataset.state, "ready", "Registration is not highlighted.");
    equal(button.textContent, "Copy file", "Copy file must retain its compact label.");
    equal(showButton.textContent, "Show file", "Show file must retain its compact label.");
    equal(getComputedStyle(showButton).backgroundColor, "rgb(35, 134, 54)", "Show file is not green.");
    assert(button.title.includes(first.name), "Registered filename is missing from the tooltip.");
    assert(button.title.includes(first.path), "Full registered path is missing.");
    assert(button.title.includes("186 bytes"), "File size is missing.");

    const stored = window.RunHistory.getFileRegistration(firstId);

    equal(stored.id, first.id, "History lost registration identity.");
    equal(stored.identity, undefined, "History must not contain filesystem identity.");
    equal(stored.root, undefined, "History must not contain root capabilities.");

    results.push("File clipboard registration is retained and displayed by its own History entry");

    button.click();

    assert(button.disabled, "Copy file did not lock during copying.");
    assert($("runButton").disabled, "Run remained enabled during file copying.");
    equal(button.dataset.state, "copying", "Missing copying state.");

    await until(() => !button.disabled, "Copy operation did not settle.");

    assert($("status").textContent.includes(`File copied · ${first.name}`),
        "Successful clipboard operation was not acknowledged.");

    assert(!$("runButton").disabled, "Run remained disabled after copying.");

    results.push("Asynchronous file copying locks execution and restores controls after success");

    assert(!showButton.disabled, "Registered file did not enable Show file.");
    assert(showButton.title.includes(first.path), "Show file does not describe the registered path.");

    showButton.click();

    assert(showButton.disabled, "Show file did not lock during validation.");
    assert(button.disabled, "Copy file remained enabled during reveal.");
    assert($("runButton").disabled, "Run remained enabled during reveal.");

    await until(() => !showButton.disabled, "Show file did not settle.");

    assert(!button.disabled, "Copy file did not recover after reveal.");
    assert(!$("runButton").disabled, "Run remained disabled after reveal.");

    assert($("status").textContent.includes(`File reveal requested · ${first.name}`),
        "Successful reveal request was not acknowledged.");

    results.push("Show file reveals the registered file and shares the existing execution lock");

    const secondId = await addHistory(second);

    loadHistory(secondId);

    equal(button.dataset.state, "ready", "Second registration is unavailable.");
    assert(button.title.includes(second.name), "Second registration did not replace the displayed selection.");

    $("rawOutputMode").click();

    assert(button.title.includes(second.name), "Raw output lost the registered file.");

    $("processedOutputMode").click();

    assert(button.title.includes(second.name), "Processed output lost the registered file.");

    button.click();

    await until(() => !button.disabled, "Second copy operation did not settle.");

    assert($("status").textContent.includes(`File copied · ${second.name}`),
        "Second file copy was not acknowledged.");

    loadHistory(firstId);

    assert(button.title.includes(first.name), "Historical file selection was not restored.");

    results.push("Raw and Processed output views preserve registration and History restores the correct file");

    const failureId = await addHistory(invalid);

    loadHistory(failureId);
    button.click();

    await until(() => !button.disabled, "Failed copy operation did not settle.");

    assert($("status").textContent.includes("Copy file failed: File changed"),
        "File validation failure was not displayed.");

    assert(!$("runButton").disabled, "Failed copying left Run disabled.");

    loadHistory(firstId);
    button.click();

    // Changing the displayed History entry must not retarget an IPC
    // request that was already started for the first registration.
    loadHistory(secondId);

    assert(button.disabled, "Changing History unlocked a pending copy.");

    await until(() => !button.disabled, "Historical copy operation did not settle.");

    assert(button.title.includes(second.name),
        "Earlier copy completion replaced the current registration.");

    equal($("status").textContent, "Loaded agent history",
        "Earlier copy completion overwrote the newly loaded History status.");

    results.push("Copy failures recover correctly and pending copies cannot overwrite a newer History selection");

    loadHistory(failureId);
    showButton.click();

    await until(() => !showButton.disabled, "Failed reveal did not settle.");

    assert($("status").textContent.includes("Show file failed: File changed"),
        "File reveal validation failure was not displayed.");

    assert(!$("runButton").disabled, "Failed reveal left execution locked.");

    loadHistory(firstId);
    showButton.click();
    loadHistory(secondId);

    assert(showButton.disabled, "Changing History unlocked a pending reveal.");
    assert(button.disabled, "Changing History unlocked Copy file during a pending reveal.");

    await until(() => !showButton.disabled, "Historical reveal did not settle.");

    assert(showButton.title.includes(second.path),
        "Earlier reveal completion replaced the current registration.");

    equal($("status").textContent, "Loaded agent history",
        "Earlier reveal completion overwrote the newly loaded History status.");

    results.push("Show file failures recover and pending reveals retain their original registration identity");

    const shellId = await addHistory(null, "shell");

    loadHistory(shellId);

    assert(button.disabled, "Shell History inherited an Agent registration.");
    assert(showButton.disabled, "Shell History inherited a reveal registration.");

    loadHistory(firstId);

    assert(!button.disabled, "Returning to registered History did not restore Copy file.");

    $("clearButton").click();

    assert(button.disabled, "Clear did not reset the displayed registration.");
    assert(showButton.disabled, "Clear did not reset the reveal registration.");
    equal(button.textContent, "Copy file", "Clear left a stale filename.");

    loadHistory(firstId);

    assert(!button.disabled, "Clear incorrectly destroyed the historical registration.");

    const emptyId = await addHistory(null);

    loadHistory(emptyId);

    assert(button.disabled, "An execution without registration inherited an earlier file.");
    assert(showButton.disabled, "An execution without registration inherited an earlier reveal capability.");

    await addHistory(null);

    equal(window.RunHistory.getFileRegistration(firstId), null,
        "An evicted History entry retained its registration.");

    results.push("Clear, Shell History, empty registrations and History eviction preserve file isolation");

    const source = [
        "@agent-start",
        '~~:copy-file path="artifacts/initial archive.zip"',
        "@agent-end"
    ].join("\n");

    const parsed = await window.copyTerminal.parseAgentInput(source);

    assert(parsed.ok, parsed.error || "copy-file did not parse.");

    const moduleIndex = parsed.modules.findIndex(module => module.type === "copy-file");

    assert(moduleIndex >= 0, "Missing copy-file module.");

    const parts = { prefix: "", raw: source, suffix: "" };

    for (const presentation of ["tools", "grid"]) {
        window.AgentUI.loadModules(parsed.modules, presentation, moduleIndex);

        const field = $("agentInputArea").querySelector(
            '[data-module-type="copy-file"] input.agent-tool-path'
        );

        assert(field, `Missing copy-file path editor in ${presentation}.`);

        equal(field.value, "artifacts/initial archive.zip",
            `Incorrect original path in ${presentation}.`);

        const updatedPath = `artifacts/${presentation} updated archive.zip`;

        field.value = updatedPath;

        const changes = window.AgentUI.getChanges();

        equal(changes.length, 1, `Unexpected edited module count in ${presentation}.`);

        const updated = window.AgentSource.applyChanges(parts, changes);

        const expected = source.replace("artifacts/initial archive.zip", updatedPath);

        equal(updated.raw, expected,
            `copy-file editing did not preserve the complete source in ${presentation}.`);

        equal(updated.prefix, "", "Unexpected prefix change.");
        equal(updated.suffix, "", "Unexpected suffix change.");

        const reparsed = await window.copyTerminal.parseAgentInput(updated.raw);

        assert(reparsed.ok, reparsed.error || "Edited invocation did not parse.");

        equal(reparsed.modules.find(module => module.type === "copy-file").args.path,
            updatedPath, "Edited path did not survive reparsing.");
    }

    window.AgentUI.clear();

    results.push("Copy file path editing preserves exact source through Tools and Grid");

    return results;
}

module.exports = { verifyFileClipboardWorkspace };