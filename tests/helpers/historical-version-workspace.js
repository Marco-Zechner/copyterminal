const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");

async function verifyHistoricalVersionWorkspace() {
    const results = [];
    const api = window.copyTerminal;
    const raw = document.getElementById("agentRawInput");
    const run = document.getElementById("runButton");
    const root = document.getElementById("rootFolder");
    const panel = document.getElementById("extensionPanel");
    const refresh = document.getElementById("refreshExtensions");
    const menuStatus = document.getElementById("extensionStatus");
    const status = document.getElementById("status");
    const diagnostics = document.getElementById("inputDiagnostics");
    const output = document.getElementById("outputText");
    const duplicate = document.getElementById("duplicateExecutionDialog");
    const id = "live-example-tool";

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 20000;

        while (!predicate()) {
            assert(performance.now() < deadline,
                `${message}\nStatus: ${status.textContent}\nMenu: ${menuStatus.textContent}`);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function row() {
        return document.querySelector(`[data-tool-id="${id}"]`);
    }

    function historyIds() {
        return [...document.querySelectorAll("[data-history-load]")]
            .map(button => button.dataset.historyLoad);
    }

    async function refreshMenu(expectedState) {
        const previous = row();

        if (panel.open) refresh.click();
        else panel.open = true;

        await until(() => row() && row() !== previous && !refresh.disabled
            && menuStatus.dataset.state === "success", "Menu refresh did not settle.");

        equal(row().dataset.trustState, expectedState, "Incorrect refreshed trust state.");
    }

    async function approve() {
        const previous = row();
        const button = [...previous.querySelectorAll("button")]
            .find(item => item.textContent === "Enable");

        assert(button && !button.disabled, "Tool cannot be approved.");

        button.click();

        await until(() => row() && row() !== previous && !refresh.disabled
            && menuStatus.dataset.state === "success", "Approval did not settle.");

        equal(row().dataset.trustState, "enabled", "Approval was not published.");

        panel.open = false;

        await until(() => diagnostics.dataset.state === "valid",
            "Approved tool did not become valid.");
    }

    async function approveDuplicateAndFinish(marker) {
        await until(() => duplicate.open, "Expected duplicate execution confirmation.");

        document.getElementById("duplicateExecutionConfirm").click();

        await until(() => !run.disabled && !duplicate.open
            && status.textContent === "Finished · exit 0",
        "Actual workspace execution did not finish successfully.");

        assert(output.value.includes(marker), `Execution output lacks ${marker}.`);
    }

    const source = window.LineEditor.getValue(raw);
    const originalConfirm = window.confirm;
    const confirmations = [];
    let acceptVersion = false;

    try {
        await refreshMenu("disabled");
        await approve();

        const prepared = await api.prepareAgentInput(source);

        equal(prepared.ok, true, "Initial version could not be prepared.");

        const binding = prepared.modules.find(module => module.dynamicTool === true)?.dynamicBinding;

        assert(binding, "Initial invocation has no version binding.");

        root.value = binding.root;
        root.dataset.rootDirty = "false";

        const beforeIds = historyIds();

        window.confirm = message => {
            assert(message.includes("different dynamic tool versions"),
                `Unexpected confirmation: ${message}`);

            confirmations.push(message);

            return acceptVersion;
        };

        // This is the actual Run button, not a direct preload invocation.
        // The previous live activation fixture retained the same source
        // in History, so the existing duplicate dialog must be approved.
        run.click();

        await approveDuplicateAndFinish("LIVE_EXECUTION:probe:3:exact payload");

        equal(confirmations.length, 0, "Initial execution requested a historical version acknowledgement.");

        const newIds = historyIds().filter(value => !beforeIds.includes(value));

        equal(newIds.length, 1, "Actual Run did not create exactly one History entry.");

        const historicalId = newIds[0];

        // The main-process fixture modifies the installed implementation
        // only after the first real worker has completely settled.
        await refreshMenu("changed");
        await approve();

        const current = await api.prepareAgentInput(source);

        equal(current.ok, true, "New approved version could not be prepared.");

        const currentBinding = current.modules.find(module => module.dynamicTool === true)?.dynamicBinding;

        assert(currentBinding, "New version binding is missing.");
        assert(currentBinding.fingerprint !== binding.fingerprint,
            "The changed version retained the old fingerprint.");

        const load = document.querySelector(`[data-history-load="${historicalId}"]`);

        assert(load, "Missing first real execution in History.");

        load.click();

        await until(() => status.textContent.includes("Loaded agent history"),
            "Real execution History did not restore.");

        equal(window.LineEditor.getValue(raw), source, "History changed the exact source.");

        const retainedOutput = output.value;
        const retainedIds = historyIds().join(",");

        run.click();

        await until(() => !run.disabled && status.textContent === "Historical tool version change cancelled",
            "Cancelling the historical version change did not stop preparation.");

        equal(confirmations.length, 1, "Changed historical version was not acknowledged.");
        assert(confirmations[0].includes(binding.fingerprint), "Historical fingerprint was omitted.");
        assert(confirmations[0].includes(currentBinding.fingerprint), "Current fingerprint was omitted.");

        equal(historyIds().join(","), retainedIds, "Cancellation created or removed History.");
        equal(output.value, retainedOutput, "Cancellation replaced previous output.");
        equal(window.LineEditor.getValue(raw), source, "Cancellation modified source.");
        equal(duplicate.open, false, "Cancelled version change proceeded to duplicate confirmation.");

        results.push("Actual Agent Run retains approved History versions and cancellation preserves the workspace");

        acceptVersion = true;

        run.click();

        await approveDuplicateAndFinish("LIVE_EXECUTION_V2:probe:3:exact payload");

        equal(confirmations.length, 2, "Version acknowledgement was not requested again.");
        equal(window.LineEditor.getValue(raw), source, "New version execution changed source.");

        const rerunIds = historyIds().filter(value => !retainedIds.split(",").includes(value));

        equal(rerunIds.length, 1, "Accepted rerun did not create exactly one new History entry.");

        results.push("Historical rerun executes the newly approved implementation only after explicit acknowledgement");
    } finally {
        window.confirm = originalConfirm;
        panel.open = false;
    }

    return results;
}

async function runHistoricalAcceptance({
    ipcMain, window, registryIpc, management, live, tools, directory, marker,
    setExecuting, executeDynamicAcceptance
}) {
    const entrypoint = path.join(directory, "index.cjs");
    const original = fs.readFileSync(entrypoint, "utf8");

    let starts = 0;
    let settlements = 0;
    let callbackError = null;

    // Replace only the isolated acceptance fixture's terminal handler.
    // Forward real processor events so the renderer exercises its normal
    // Run, output and History publication lifecycle.
    ipcMain.removeHandler("terminal:start");

    ipcMain.handle("terminal:start", (event, request) => {
        let prepared;

        try {
            prepared = registryIpc.consume(event, request);
        } catch (error) {
            return { ok: false, error: error.message, code: error.code };
        }

        assert.equal(request.mode, "agent");
        assert.equal(request.cwd, tools);

        setExecuting(true);

        try {
            const result = prepared.snapshot.service.run({
                input: request.input,
                cwd: request.cwd,
                extensionConfig: management.config,
                onOutput(value, metadata = {}) {
                    if (!window.isDestroyed()) {
                        window.webContents.send("terminal:output", {
                            ...metadata, text: String(value ?? ""), stream: metadata.stream ?? "agent"
                        });
                    }
                },
                onExit(exit) {
                    settlements++;
                    setExecuting(false);

                    try {
                        assert.equal(exit.code, 0);

                        if (settlements === 1) {
                            const changed = original.replace("LIVE_EXECUTION:", "LIVE_EXECUTION_V2:");

                            assert.notEqual(changed, original);

                            fs.writeFileSync(entrypoint, changed);

                            live.invalidate();
                            window.webContents.send("agent:registry-changed");
                        }
                    } catch (error) {
                        callbackError = error;
                    }

                    if (!window.isDestroyed()) {
                        window.webContents.send("terminal:exit", { ...exit, mode: "agent" });
                    }
                }
            });

            if (result?.ok !== true) {
                setExecuting(false);
                return result;
            }

            starts++;

            return { ok: true };
        } catch (error) {
            setExecuting(false);
            return { ok: false, error: error.message };
        }
    });

    const results = await executeDynamicAcceptance(
        "Historical dynamic tool version acceptance", verifyHistoricalVersionWorkspace
    );

    if (callbackError) throw callbackError;

    assert.equal(starts, 2);
    assert.equal(settlements, 2);
    assert.equal(results.length, 2);
    assert.equal(fs.readFileSync(marker, "utf8"), "launched\nlaunched\nlaunched\n");
    assert.equal(management.store.get("live-example-tool").state, "enabled");

    return results;
}

module.exports = { runHistoricalAcceptance };