const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

async function verifyLateStopWorkspace() {
    const get = id => document.getElementById(id);
    const status = get("status");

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
            assert(performance.now() < deadline, `${message}\nCurrent status: ${status.textContent}`);
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function setEditor(id, source) {
        const editor = get(id);
        window.LineEditor.setValue(editor, source);
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    const scenarios = [
        { id: "success", status: "Finished · exit 0", reminder: false },
        { id: "failure", status: "Finished · exit 1", reminder: false },
        { id: "cancelled", status: "Stopped", reminder: false },
        { id: "published", status: "Finished · exit 0", reminder: true }
    ];

    get("agentMode").click();
    get("rawInputMode").click();

    await until(() => get("rawInputMode").getAttribute("aria-pressed") === "true",
        "Agent Raw input is unavailable.");

    for (const scenario of scenarios) {
        const token = `late-stop-${scenario.id}`;
        const source = ["@agent-" + "start", `~~:echo ${token}`, "@agent-" + "end"].join("\n");

        get("clearButton").click();

        setEditor("inputPrefix", "");
        setEditor("agentRawInput", source);
        setEditor("inputSuffix", "");

        const oldIds = new Set(Array.from(document.querySelectorAll("[data-history-load]"),
            button => button.dataset.historyLoad));

        await until(() => !get("runButton").disabled, "Late Stop fixture cannot start.");

        get("runButton").click();

        // The fixture sends output but withholds completion until Stop
        // arrives. No timer is used to approximate this race.
        await until(() => get("outputText").value.includes(token) && !get("stopButton").disabled,
            "Late Stop fixture did not enter its controlled completion window.");

        get("stopButton").click();

        await until(() => !get("runButton").disabled && get("stopButton").disabled,
            "Late Stop fixture did not settle.");

        equal(status.textContent, scenario.status, `Incorrect settled outcome for ${scenario.id}.`);
        assert(get("outputText").value.includes(token), "Stop discarded existing output.");

        const viewer = get("reminderViewerButton");

        equal(viewer.hidden, !scenario.reminder, "Incorrect contextual reminder visibility.");

        if (scenario.reminder) {
            assert(!viewer.disabled, "Already delivered reminder is unavailable.");

            viewer.click();

            const dialog = get("reminderViewer");
            assert(dialog?.open, "Retained reminder viewer did not open.");
            assert(dialog.textContent.includes("Already prepared advisory guidance."),
                "Late Stop discarded valid retained guidance.");

            get("reminderViewerClose").click();
            await until(() => !get("reminderViewer"), "Reminder viewer did not close.");
        }

        const loadButton = Array.from(document.querySelectorAll("[data-history-load]"))
            .find(button => !oldIds.has(button.dataset.historyLoad));

        assert(loadButton, `Missing History entry for ${scenario.id}.`);

        loadButton.click();

        await until(() => status.textContent === "Loaded agent history",
            "Late Stop History could not be restored.");

        assert(get("outputText").value.includes(token), "History lost the settled execution output.");
        equal(viewer.hidden, !scenario.reminder, "History changed retained reminder availability.");
    }

    return ["Agent late Stop preserves authoritative settlement and historical advisory context"];
}

async function runLateStopAcceptance({ ipcMain, window, registryIpc, executeDynamicAcceptance }) {
    const content = "Already prepared advisory guidance.";

    const report = {
        entries: [{
            id: "late-stop-reminder", detector: "native-file-tool",
            priority: 50, cooldownRuns: 3,
            content, bytes: Buffer.byteLength(content),
            sha256: createHash("sha256").update(content).digest("hex"),
            trigger: {
                ordinal: 1, tool: "pwsh", operation: "write-text",
                suggestedTools: ["write"], reason: "Synthetic settled observation."
            }
        }],
        diagnostics: [], limited: false
    };

    const outcomes = new Map([
        ["late-stop-success", { code: 0, signal: null }],
        ["late-stop-failure", { code: 1, signal: null }],
        ["late-stop-cancelled", { code: null, signal: "stopped" }],
        ["late-stop-published", { code: 0, signal: null, reminderReport: report }]
    ]);

    let pending = null;
    const starts = [];
    const stops = [];

    // Earlier real worker and extension scenarios have already settled.
    // Replace only their execution transport for this final renderer test.
    // Real Agent preparation and the actual preload bridge remain in use.
    ipcMain.removeHandler("terminal:start");
    ipcMain.removeHandler("terminal:stop");

    ipcMain.handle("terminal:start", (event, request) => {
        assert.equal(event.sender, window.webContents);
        assert.equal(request.mode, "agent");
        assert.equal(pending, null);

        const matches = [...outcomes.keys()].filter(token => request.input.includes(`~~:echo ${token}`));

        assert.equal(matches.length, 1, "Unexpected late Stop fixture input.");
        registryIpc.consume(event, request);

        const token = matches[0];
        const transcript = `${token}\r\n`;
        const sender = event.sender;

        starts.push(token);
        pending = { sender, token, result: outcomes.get(token) };

        sender.send("terminal:output", {
            text: transcript, processedText: transcript, stream: "agent"
        });

        return { ok: true };
    });

    ipcMain.handle("terminal:stop", event => {
        assert.equal(event.sender, window.webContents);
        assert.ok(pending, "Unexpected Stop without pending fixture completion.");
        assert.equal(pending.sender, event.sender);

        const settled = pending;
        pending = null;
        stops.push(settled.token);

        settled.sender.send("terminal:exit", { mode: "agent", ...settled.result });

        return { ok: true };
    });

    try {
        const results = await executeDynamicAcceptance("Agent late Stop acceptance", verifyLateStopWorkspace);

        assert.equal(results.length, 1);
        assert.deepEqual(starts, [...outcomes.keys()]);
        assert.deepEqual(stops, starts);
        assert.equal(pending, null);

        return results;
    } finally {
        pending = null;
        ipcMain.removeHandler("terminal:start");
        ipcMain.removeHandler("terminal:stop");
    }
}

module.exports = { runLateStopAcceptance };