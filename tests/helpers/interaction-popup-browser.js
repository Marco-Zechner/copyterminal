const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const profile = process.env.COPYTERMINAL_INTERACTION_TEST_PROFILE;

if (!profile || !fs.statSync(profile).isDirectory()) {
    throw new Error("Missing isolated interaction test profile.");
}

app.setPath("userData", profile);
app.setPath("sessionData", profile);

const uiDirectory = path.resolve(__dirname, "../../ui");
const fixturePath = path.join(profile, "interaction-fixture.html");

// Use the production markup, CSS, History model and popup controller,
// but exclude unrelated workspace initialization for deterministic IPC tests.
const source = fs.readFileSync(path.join(uiDirectory, "index.html"), "utf8");

// Retain the production dependency order and original script attributes.
// Include the complete shared model/highlighting chain, then only the
// History and interaction controllers required by this fixture.
const productionScripts = [...source.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)]
    .map(match => match[0]);

function scriptIndex(file) {
    const index = productionScripts.findIndex(script => script.includes(`src="${file}"`));

    if (index < 0) throw new Error(`Missing production script: ${file}`);

    return index;
}

const firstSharedScript = scriptIndex("../agent/protocol.js");
const lastSharedScript = scriptIndex("output-model.js");

if (lastSharedScript < firstSharedScript) {
    throw new Error("Unexpected production dependency order.");
}

const fixtureScripts = [
    ...productionScripts.slice(firstSharedScript, lastSharedScript + 1),
    ...[
        "../agent/execution-identity.js",
        "history.js",
        "history-navigation.js",
        "history-range.js",
        "interactive-process.js"
    ].map(file => productionScripts[scriptIndex(file)])
].join("\n");

const fixture = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace("<head>", `<head><base href="${pathToFileURL(uiDirectory + path.sep).href}">`)
    .replace("</body>", `${fixtureScripts}\n</body>`);

fs.writeFileSync(fixturePath, fixture, "utf8");

const calls = [];
let owner = null;
let pendingReply = null;

const { createSectionDeadline } = require("../../agent/section-deadline");
const deadlines = new Map();

let deadlineTime = 0;

ipcMain.handle("root:load", () => ({
    ok: true, path: profile, source: "default"
}));

ipcMain.handle("terminal:start", (event, request) => {
    owner = event.sender;
    calls.push({ type: "start", ...request });
    return { ok: true };
});

const nativeLineEnding = process.platform === "linux" ? "\n" : "\r\n";

ipcMain.handle("terminal:interaction-operation", async (event, request) => {
    if (event.sender !== owner) {
        return { ok: false, error: "Wrong sender" };
    }

    calls.push({ ...request });

    if (request.value === "DELAYED" + nativeLineEnding) {
        return new Promise(resolve => { pendingReply = resolve; });
    }

    if (request.value === "REJECT" + nativeLineEnding) {
        return { ok: false, error: "Simulated write failure" };
    }

    if (request.action === "terminate" && request.id === "reject-terminate") {
        return { ok: false, error: "Simulated termination failure" };
    }

    if (["deadline-state", "pause-deadline", "resume-deadline"].includes(request.action)) {
        const clock = deadlines.get(request.id);

        if (!clock) return { ok: false, error: "No section deadline" };

        if (request.action === "deadline-state") {
            if (request.id === "deadline-delayed") {
                return new Promise(resolve => { pendingReply = resolve; });
            }

            return { ok: true, deadline: clock.snapshot() };
        }

        if (request.id === "deadline-reject") {
            return { ok: false, error: "Simulated pause failure" };
        }

        const ok = request.action === "pause-deadline"
            ? clock.pause()
            : clock.resume();

        return ok
            ? { ok: true, deadline: clock.snapshot() }
            : { ok: false, error: "Deadline action rejected" };
    }

    return { ok: true };
});

async function verifyPopup() {
    const $ = id => document.getElementById(id);
    const checks = [];

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 4000;

        while (!predicate()) {
            if (performance.now() >= deadline) throw new Error(message);

            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    const api = window.copyTerminal;
    const controller = window.InteractiveProcess;
    const panel = $("interactiveProcessPanel");
    const input = $("interactiveProcessInput");
    const form = $("interactiveProcessForm");
    const send = $("interactiveProcessSend");

    assert(controller, "Popup controller did not initialize.");
    assert(window.RunHistory, "Production History model did not initialize.");
    assert(window.OutputModel, "Output model did not initialize.");
    assert(window.AgentExecutionIdentity, "Execution identity model did not initialize.");
    assert(window.HistoryNavigation, "History navigation model did not initialize.");
    assert(panel.hidden, "Popup should start hidden.");
    assert($("interactionButton").disabled, "Interaction must start disabled.");
    const policy = $("executionInputPolicy");

    assert(!$("interactiveRunOption"), "Temporary activation checkbox remains.");
    assert(policy.value === "auto", "Automatic interaction must be selected by default.");
    assert(controller.isEnabled(), "Default execution does not support interaction.");

    controller.setOptionDisabled(true);
    assert(policy.disabled, "Execution policy was not locked.");
    controller.setOptionDisabled(false);

    policy.value = "closed";
    assert(!controller.isEnabled(), "Non-interactive override was ignored.");

    policy.value = "auto";
    assert(controller.isEnabled(), "Automatic interaction could not be restored.");

    controller.beginRun(controller.isEnabled());

    // Verify that omitting the optional IPC argument uses automatic input.
    await api.start("shell", "fixture", "C:/fixture");

    checks.push("Default activation and preload start option");

    window.popupTest = {
        checks,
        until,
        submit(value) {
            input.value = value;
            form.requestSubmit();
        }
    };
}

async function main() {
    const win = new BrowserWindow({
        show: false,
        width: 1200,
        height: 800,
        webPreferences: {
            preload: path.join(uiDirectory, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    await win.loadFile(fixturePath);
    await win.webContents.executeJavaScript(`(${verifyPopup.toString()})()`);

    const execute = source => win.webContents.executeJavaScript(source);

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function snapshot(id, type, transcript, extra = {}) {
        win.webContents.send("terminal:interaction", {
            id, type, transcript,
            mode: "agent",
            cwd: "C:/initial",
            identity: {
                sectionId: "section-1",
                toolId: "tool-1",
                toolName: "pwsh",
                cwd: "C:/active"
            },
            active: type !== "close",
            inputOpen: type !== "close",
            inputClosedReason: null,
            omittedChars: 0,
            ...extra
        });
    }

    async function check(name, code) {
        await execute(`(async () => {
            const $ = id => document.getElementById(id);
            const { until, submit } = window.popupTest;
            function assert(value, message) { if (!value) throw new Error(message); }
            ${code}
        })()`);

        console.log("PASS: " + name);
    }

    assert(calls[0]?.type === "start" && calls[0].nativeInteraction === true,
        "Preload did not forward interactive activation.");

    await check("Header, footer and Find controls remain visible and nonoverlapping at different widths", `
        const header = document.querySelector(".app-header");
        const toolbar = document.querySelector(".toolbar-bottom");
        const footer = document.querySelector(".app-footer");
        const workspace = $("workspace");
        const find = $("workspaceFindPanel");
        const replaceRow = $("workspaceFindReplacementRow");
        const view = $("inputViewToggle");
        const policy = $("executionInputPolicy");
        const stop = $("stopButton");
        const count = $("outputCount");
        const file = $("copyFileButton");
        const findCount = $("workspaceFindCount");

        const original = {
            toolbarWidth: toolbar.style.width,
            footerWidth: footer.style.width,
            findWidth: find.style.width,
            viewHidden: view.hidden,
            findHidden: find.hidden,
            replaceHidden: replaceRow.hidden,
            policy: policy.value,
            stopDisabled: stop.disabled,
            count: count.textContent,
            fileText: file.textContent,
            findCount: findCount.textContent
        };

        const topIds = [
            "shellMode", "agentMode", "hotfixMode",
            "rawInputMode", "toolsInputMode", "gridInputMode",
            "pasteButton", "runButton", "stopButton",
            "interactionButton", "executionInputPolicy", "workspaceFindButton"
        ];

        const bottomIds = [
            "processedOutputMode", "rawOutputMode",
            "outputCount", "copyButton", "copyFileButton", "showFileButton", "clearButton"
        ];

        const findIds = [
            "workspaceFindTarget", "workspaceFindScope", "workspaceFindQuery",
            "workspaceFindCount", "workspaceFindPrevious", "workspaceFindNext",
            "workspaceFindCase", "workspaceFindReplacementToggle", "workspaceFindClose",
            "workspaceFindReplacement", "workspaceFindReplace", "workspaceFindReplaceAll"
        ];

        function overlaps(a, b) {
            return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        }

        function checkControls(container, ids, width) {
            const bounds = container.getBoundingClientRect();

            for (let i = 1; i < ids.length; i++) {
                const previous = $(ids[i - 1]);
                const current = $(ids[i]);

                assert(previous.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING,
                    current.id + " is incorrectly ordered after " + previous.id);
            }

            const rectangles = ids.map(id => ({
                id,
                rect: $(id).getBoundingClientRect()
            }));

            for (const { id, rect } of rectangles) {
                assert(container.contains($(id)), id + " belongs to the wrong toolbar");

                assert(rect.width > 0 && rect.height > 0,
                    id + " is invisible at width " + width);

                assert(rect.left >= bounds.left - 1 &&
                    rect.right <= bounds.right + 1 &&
                    rect.top >= bounds.top - 1 &&
                    rect.bottom <= bounds.bottom + 1,
                    id + " exceeds toolbar bounds at width " + width);
            }

            for (let i = 0; i < rectangles.length; i++) {
                for (let j = i + 1; j < rectangles.length; j++) {
                    const a = rectangles[i];
                    const b = rectangles[j];

                    assert(!overlaps(a.rect, b.rect),
                        a.id + " overlaps " + b.id + " at width " + width);
                }
            }
        }

        function assertReachable(element, width) {
            const rect = element.getBoundingClientRect();

            const hit = document.elementFromPoint(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2
            );

            assert(hit === element || element.contains(hit),
                element.id + " is obstructed at width " + width);
        }

        try {
            assert(header.contains(toolbar), "Execution toolbar left the header.");
            assert(workspace.nextElementSibling === footer,
                "Output footer is not immediately after the workspace.");

            assert(!header.contains($("copyButton")),
                "Copy remains in the header.");

            assert(!footer.contains($("workspaceFindButton")),
                "Find moved into the footer.");

            view.hidden = false;
            stop.disabled = false;
            find.hidden = false;
            replaceRow.hidden = false;

            count.textContent = "1234567 chars · 12345 lines";
            file.textContent = "Copy file";
            findCount.textContent = "50,000 of 50,000+";

            for (const selectedPolicy of ["auto", "closed"]) {
                policy.value = selectedPolicy;

                for (const width of [innerWidth, 1100, 1000, 920, 760, 520, 400]) {
                    if (width > innerWidth) continue;

                    toolbar.style.width = width + "px";
                    footer.style.width = width + "px";
                    find.style.width = width + "px";

                    checkControls(toolbar, topIds, width);
                    checkControls(footer, bottomIds, width);
                    checkControls(find, findIds, width);

                    assertReachable(stop, width);
                    assertReachable($("workspaceFindButton"), width);
                    assertReachable($("copyButton"), width);
                    assertReachable($("copyFileButton"), width);
                    assertReachable($("showFileButton"), width);
                    assertReachable($("clearButton"), width);
                    assertReachable($("workspaceFindClose"), width);

                    const headerBounds = header.getBoundingClientRect();
                    const workspaceBounds = workspace.getBoundingClientRect();
                    const footerBounds = footer.getBoundingClientRect();

                    assert(headerBounds.bottom <= workspaceBounds.top + 1,
                        "Header covers workspace at width " + width);

                    assert(workspaceBounds.bottom <= footerBounds.top + 1,
                        "Footer covers workspace at width " + width);

                    assert(footerBounds.bottom <= innerHeight + 1,
                        "Footer is outside the viewport at width " + width);

                    assert(getComputedStyle(footer).position !== "fixed" &&
                        getComputedStyle(footer).position !== "absolute",
                        "Footer is an overlay rather than a layout element.");
                }
            }

            // At a normal window width, closing Find must give the
            // occupied vertical space back to the editor workspace.
            toolbar.style.width = original.toolbarWidth;
            footer.style.width = original.footerWidth;
            find.style.width = original.findWidth;

            const expandedHeight = workspace.getBoundingClientRect().height;

            find.hidden = true;

            assert(workspace.getBoundingClientRect().height > expandedHeight,
                "Closing Find did not return editor space.");
        } finally {
            toolbar.style.width = original.toolbarWidth;
            footer.style.width = original.footerWidth;
            find.style.width = original.findWidth;
            view.hidden = original.viewHidden;
            find.hidden = original.findHidden;
            replaceRow.hidden = original.replaceHidden;
            policy.value = original.policy;
            stop.disabled = original.stopDisabled;
            count.textContent = original.count;
            file.textContent = original.fileText;
            findCount.textContent = original.findCount;
        }
    `);

    snapshot("first", "open", "FIRST> ");

    await check("Interaction-capable processes start without opening the popup", `
        await until(() => !$("interactionButton").disabled, "Manual interaction unavailable.");

        assert($("interactiveProcessPanel").hidden, "Popup opened before prompt detection.");
        assert($("interactiveProcessOutput").textContent === "FIRST> ", "Initial output lost.");
        assert(!$("interactiveProcessSend").disabled, "Input capability unavailable.");
    `);

    snapshot("first", "update", "FIRST> ", { promptReason: "input-label" });

    await check("A detected prompt automatically opens the original process", `
        await until(() => !$("interactiveProcessPanel").hidden, "Popup did not open.");
        assert(!$("interactiveProcessSend").disabled, "Input is disabled.");
        assert($("interactiveProcessOutput").textContent === "FIRST> ", "Partial prompt lost.");
        assert($("interactiveProcessIdentity").textContent.includes("pwsh"), "Missing tool identity.");
        assert($("interactiveProcessRoot").textContent === "C:/active", "Incorrect active root.");
    `);

    await check("Terminal input is inline with the transcript", `
        const output = $("interactiveProcessOutput");
        const transcript = $("interactiveProcessTranscript");
        const input = $("interactiveProcessInput");

        assert(input.parentElement === output, "Input is outside the terminal.");
        assert(transcript.nextElementSibling === input, "Input is not after the transcript.");
        assert($("interactiveProcessSend").hidden, "Separate Send button is visible.");

        input.focus();
        input.value = "draft";

        assert(document.activeElement === input, "Terminal input cannot receive focus.");
        assert(!input.hidden, "Inline caret is hidden.");
    `);

    await check("Popup can be dragged using its header", `
        const panel = $("interactiveProcessPanel");
        const header = panel.querySelector(".interactive-process-header");
        const before = panel.getBoundingClientRect();

        const x = before.left + 60;
        const y = before.top + 20;

        header.dispatchEvent(new PointerEvent("pointerdown", {
            pointerId: 7, button: 0, clientX: x, clientY: y, bubbles: true
        }));

        window.dispatchEvent(new PointerEvent("pointermove", {
            pointerId: 7, clientX: x - 100, clientY: y - 100
        }));

        window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7 }));

        const after = panel.getBoundingClientRect();

        assert(Math.abs(after.left - (before.left - 100)) < 2, "Horizontal drag failed.");
        assert(Math.abs(after.top - (before.top - 100)) < 2, "Vertical drag failed.");
        assert(Math.abs(after.width - before.width) < 2, "Dragging changed width.");
    `);

    await check("Popup can be resized using its bottom-right corner", `
        const panel = $("interactiveProcessPanel");
        const handle = $("interactiveProcessResize");
        const before = panel.getBoundingClientRect();

        handle.dispatchEvent(new PointerEvent("pointerdown", {
            pointerId: 8, button: 0, clientX: before.right, clientY: before.bottom, bubbles: true
        }));

        window.dispatchEvent(new PointerEvent("pointermove", {
            pointerId: 8, clientX: before.right + 60, clientY: before.bottom + 50
        }));

        window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 8 }));

        const after = panel.getBoundingClientRect();

        assert(Math.abs(after.width - (before.width + 60)) < 2, "Width resize failed.");
        assert(Math.abs(after.height - (before.height + 50)) < 2, "Height resize failed.");
        assert(after.right <= innerWidth && after.bottom <= innerHeight, "Panel exceeds viewport.");
    `);

    await check("Hide preserves input and does not send anything", `
        $("interactiveProcessInput").value = "unfinished answer";
        $("interactiveProcessHide").click();
        assert($("interactiveProcessPanel").hidden, "Popup did not hide.");
        assert(!$("interactionButton").disabled, "Reopen unavailable.");
    `);

    assert(calls.length === 1, "Hiding issued an unexpected IPC operation.");

    snapshot("first", "update", "FIRST> Additional output", {
        promptReason: "input-label"
    });

    await check("Hidden popup receives new output and reopens without losing input", `
        await until(() => $("interactiveProcessOutput").textContent.includes("Additional output"), "Hidden output missing.");
        assert($("interactiveProcessPanel").hidden, "Update unexpectedly reopened popup.");
        $("interactionButton").click();
        assert($("interactiveProcessInput").value === "unfinished answer", "Draft input lost.");
        assert(!$("interactiveProcessPanel").hidden, "Reopen failed.");
    `);

    await check("Send forwards a line and clears input after acknowledgement", `
        submit("19");
        await until(() => $("interactiveProcessInput").value === "" && !$("interactiveProcessSend").disabled, "Send did not settle.");
    `);

    assert(calls.at(-1)?.id === "first" && calls.at(-1)?.value === "19" + nativeLineEnding &&
        calls.at(-1)?.echo === true, "Incorrect line submission or echo option.");

    await check("Empty input submits an actual newline", `
        submit("");
        await until(() => !$("interactiveProcessSend").disabled, "Empty input did not settle.");
    `);

    assert(calls.at(-1)?.value === nativeLineEnding, "Empty line not submitted.");

    await check("Local echo can be disabled for sensitive input", `
        const echo = $("interactiveProcessEcho");
        echo.click();

        assert(!echo.checked, "Echo is still enabled.");
        assert($("interactiveProcessInput").type === "password", "Sensitive input is not masked.");

        submit("private");
        await until(() => !$("interactiveProcessSend").disabled, "Sensitive submission did not settle.");

        echo.click();

        assert(echo.checked, "Echo could not be re-enabled.");
        assert($("interactiveProcessInput").type === "text", "Ordinary input remains masked.");
    `);

    assert(calls.at(-1)?.value === "private" + nativeLineEnding && calls.at(-1)?.echo === false,
        "Sensitive input was submitted with local echo enabled.");

    await check("Failed writes retain input and show an error", `
        submit("REJECT");
        await until(() => !$("interactiveProcessError").hidden, "Write error not shown.");
        assert($("interactiveProcessInput").value === "REJECT", "Failed input was discarded.");
        assert($("interactiveProcessError").textContent.includes("Simulated write failure"), "Wrong error.");
    `);

    snapshot("first", "update", "\x1b[31m<unsafe-html>\x1b[0m SECOND> ", {
        omittedChars: 500
    });

    await check("Transcript renders literal text and reports truncation", `
        await until(() => $("interactiveProcessOutput").textContent.includes("SECOND>"), "Output missing.");
        assert($("interactiveProcessOutput").textContent === "<unsafe-html> SECOND> ", "Display conversion incorrect.");
        assert(!$("interactiveProcessOutput").querySelector("unsafe-html"), "Output interpreted as markup.");
        assert(!$("interactiveProcessOmitted").hidden, "Omission notice missing.");
    `);

    await check("Delayed input disables duplicate submissions", `
        submit("DELAYED");
        await until(() => $("interactiveProcessSend").disabled, "Pending send not disabled.");
        assert($("interactiveProcessInput").disabled, "Pending input editable.");
        assert(!$("interactiveProcessStop").disabled, "Stop unavailable while input is pending.");

        $("interactiveProcessHide").click();
        assert($("interactiveProcessPanel").hidden, "Waiting process could not be hidden.");
    `);

    const deadline = Date.now() + 4000;

    while (!pendingReply) {
        if (Date.now() >= deadline) throw new Error("Delayed input did not reach IPC.");
        await new Promise(resolve => setTimeout(resolve, 20));
    }

    snapshot("first", "close", "FIRST SESSION FINISHED");
    snapshot("second", "open", "NEW PROCESS> ", {
        identity: {
            sectionId: "section-2",
            toolId: "tool-2",
            toolName: "exec",
            cwd: "C:/other"
        }
    });

    await check("New process starts with independent input state", `
        await until(() => $("interactiveProcessOutput").textContent === "NEW PROCESS> ", "New session missing.");
        assert(!$("interactiveProcessSend").disabled, "Old pending request blocks new process.");
        assert($("interactiveProcessPanel").hidden, "New session opened without a prompt.");

        $("interactiveProcessInput").value = "new draft";
    `);

    snapshot("second", "update", "NEW PROCESS> ", {
        promptReason: "question"
    });

    await check("A later process can automatically open despite earlier dismissal", `
        await until(() => !$("interactiveProcessPanel").hidden, "Previous dismissal blocked the new process.");

        assert($("interactiveProcessInput").value === "new draft", "Automatic opening discarded the draft.");
    `);

    pendingReply({ ok: true });
    pendingReply = null;

    // Give the old asynchronous IPC response time to reach the renderer.
    await new Promise(resolve => setTimeout(resolve, 100));

    await check("Old acknowledgements cannot clear a new process's draft", `
        assert($("interactiveProcessInput").value === "new draft", "Stale acknowledgement modified current input.");
    `);

    snapshot("first", "update", "STALE OUTPUT");

    await check("Stale output cannot replace the current transcript", `
        await new Promise(resolve => setTimeout(resolve, 100));
        assert($("interactiveProcessOutput").textContent === "NEW PROCESS> ", "Stale output accepted.");
    `);

    await check("EOF closes input but retains active process controls", `
        $("interactiveProcessEOF").click();
        await until(() => $("interactiveProcessState").textContent.includes("closed"), "EOF did not settle.");
        assert($("interactiveProcessSend").disabled, "Send still enabled after EOF.");
        assert($("interactiveProcessEOF").disabled, "EOF still enabled.");
        assert(!$("interactiveProcessStop").disabled, "Stop disabled after EOF.");
    `);

    assert(calls.at(-1)?.id === "second" && calls.at(-1)?.action === "end",
        "EOF targeted the wrong process.");

    snapshot("second", "update", "OUTPUT AFTER EOF", {
        inputOpen: false,
        inputClosedReason: "Process input has been closed."
    });

    await check("Output continues after EOF and scoped Stop is available", `
        await until(() => $("interactiveProcessOutput").textContent === "OUTPUT AFTER EOF", "Post-EOF output lost.");
        $("interactiveProcessStop").click();
        await until(() => $("interactiveProcessState").textContent === "Stopping execution...", "Stop not requested.");
    `);

    const stopDeadline = Date.now() + 4000;

    while (calls.at(-1)?.action !== "stop") {
        if (Date.now() >= stopDeadline) throw new Error("Stop did not reach IPC.");
        await new Promise(resolve => setTimeout(resolve, 20));
    }

    assert(calls.at(-1).id === "second", "Stop targeted the wrong session.");

    snapshot("second", "close", "FINAL OUTPUT");

    await check("Finished processes hide automatically and retain their final transcript", `
        await until(() => $("interactiveProcessOutput").textContent === "FINAL OUTPUT", "Final output missing.");

        assert($("interactiveProcessPanel").hidden, "Completed process did not hide automatically.");
        assert(!$("interactionButton").disabled, "Completed transcript is no longer accessible.");
        assert($("interactiveProcessSend").disabled, "Finished process accepts input.");
        assert($("interactiveProcessEOF").disabled, "Finished process accepts EOF.");
        assert($("interactiveProcessStop").disabled, "Finished process accepts Stop.");

        $("interactionButton").click();

        assert(!$("interactiveProcessPanel").hidden, "Completed transcript could not be reopened.");
        assert($("interactiveProcessOutput").textContent === "FINAL OUTPUT", "Final transcript lost.");

        window.InteractiveProcess.finishRun();

        assert(!$("interactiveProcessPanel").hidden, "Run completion hid a deliberately reopened transcript.");

        $("interactiveProcessHide").click();
    `);

    await execute("window.InteractiveProcess.beginRun(true)");

    snapshot("manual", "open", "Unrecognized application prompt");

    await check("Manual interaction remains available without prompt detection", `
        await until(() => !$("interactionButton").disabled, "Manual session unavailable.");

        assert($("interactiveProcessPanel").hidden, "Unrecognized output opened the popup.");

        $("interactionButton").click();

        assert(!$("interactiveProcessPanel").hidden, "Manual opening failed.");
        assert(!$("interactiveProcessInput").disabled, "Manual input unavailable.");

        $("interactiveProcessInput").value = "manual draft";
        $("interactiveProcessHide").click();

        assert($("interactiveProcessPanel").hidden, "Manual session could not be hidden.");
    `);

    snapshot("manual", "update", "Unrecognized application prompt", {
        promptReason: "input-label"
    });

    await execute(`(async () => {
        await new Promise(resolve => setTimeout(resolve, 100));

        if (!document.getElementById("interactiveProcessPanel").hidden) {
            throw new Error("Prompt detection reopened a dismissed process.");
        }

        document.getElementById("interactionButton").click();

        if (document.getElementById("interactiveProcessInput").value !== "manual draft") {
            throw new Error("Manual draft was lost.");
        }

        document.getElementById("interactiveProcessHide").click();
    })()`);

    snapshot("manual", "close", "FINAL MANUAL OUTPUT", {
        promptReason: "input-label"
    });

    await execute(`(async () => {
        await window.popupTest.until(
            () => document.getElementById("interactiveProcessOutput").textContent === "FINAL MANUAL OUTPUT",
            "Final manual transcript missing."
        );

        if (!document.getElementById("interactiveProcessPanel").hidden) {
            throw new Error("Finished process reopened the popup.");
        }
    })()`);

    await execute("window.InteractiveProcess.beginRun(true)");

    snapshot("finish-fallback", "open", "Waiting for completion");

    await check("Run completion hides an active popup even without a close event", `
        await until(() => !$("interactionButton").disabled, "Session unavailable.");

        $("interactionButton").click();

        assert(!$("interactiveProcessPanel").hidden, "Manual opening failed.");

        window.InteractiveProcess.finishRun();

        assert($("interactiveProcessPanel").hidden, "Run completion did not hide the popup.");
        assert($("interactiveProcessInput").disabled, "Finished run still accepts input.");

        $("interactionButton").click();

        assert($("interactiveProcessOutput").textContent === "Waiting for completion",
            "Fallback completion discarded the transcript.");

        assert($("interactiveProcessStop").disabled, "Finished run still accepts Stop.");
    `);

    await execute("window.InteractiveProcess.beginRun(true)");

    snapshot("shell-termination", "open", "Enter value: ", {
        mode: "shell",
        canTerminate: false,
        promptReason: "input-label"
    });

    await check("Shell exposes whole-run Stop but not individual tool termination", `
        await until(() => !$("interactiveProcessPanel").hidden, "Shell popup unavailable.");

        assert($("interactiveProcessTerminate").hidden, "Shell exposes Agent termination.");
        assert(!$("interactiveProcessStop").disabled, "Shell Stop unavailable.");
    `);

    snapshot("shell-termination", "close", "SHELL FINISHED", {
        mode: "shell",
        canTerminate: false
    });

    snapshot("reject-terminate", "open", "Enter value: ", {
        canTerminate: true,
        terminationRequested: false,
        promptReason: "input-label"
    });

    await check("Rejected tool termination restores input and termination controls", `
        await until(() => !$("interactiveProcessPanel").hidden &&
            !$("interactiveProcessTerminate").disabled, "Termination control unavailable.");

        $("interactiveProcessInput").value = "unfinished answer";
        $("interactiveProcessTerminate").click();

        await until(() => !$("interactiveProcessError").hidden, "Termination error missing.");

        assert($("interactiveProcessError").textContent.includes("Simulated termination failure"),
            "Incorrect termination error.");

        assert(!$("interactiveProcessTerminate").disabled, "Cannot retry termination.");
        assert(!$("interactiveProcessInput").disabled, "Rejected termination disabled input.");
        assert($("interactiveProcessInput").value === "unfinished answer", "Draft input lost.");
        assert(!$("interactiveProcessStop").disabled, "Whole-run Stop unavailable.");
    `);

    assert(calls.at(-1)?.id === "reject-terminate" &&
        calls.at(-1)?.action === "terminate", "Rejected termination targeted the wrong session.");

    snapshot("reject-terminate", "close", "REJECTED SESSION FINISHED");

    snapshot("terminate-after-eof", "open", "WAITING AFTER EOF", {
        canTerminate: true,
        terminationRequested: false,
        inputOpen: false,
        inputClosedReason: "Process input has been closed."
    });

    await check("Agent termination remains available after EOF", `
        await until(() => $("interactiveProcessOutput").textContent === "WAITING AFTER EOF",
            "EOF session unavailable.");

        $("interactionButton").click();

        assert(!$("interactiveProcessTerminate").hidden, "Agent termination is hidden.");
        assert(!$("interactiveProcessTerminate").disabled, "EOF disabled termination.");
        assert($("interactiveProcessInput").disabled, "EOF did not disable input.");
        assert(!$("interactiveProcessStop").disabled, "EOF disabled whole-run Stop.");
    `);

    const operationsBeforeTermination = calls.length;

    await check("Termination disables duplicate requests but retains whole-run Stop", `
        $("interactiveProcessTerminate").click();
        $("interactiveProcessTerminate").click();

        await until(() => $("interactiveProcessState").textContent === "Terminating tool...",
            "Termination status missing.");

        assert($("interactiveProcessTerminate").disabled, "Duplicate termination possible.");
        assert($("interactiveProcessSend").disabled, "Terminating process accepts input.");
        assert($("interactiveProcessEOF").disabled, "Terminating process accepts EOF.");
        assert(!$("interactiveProcessStop").disabled, "Whole-run Stop unavailable during termination.");
    `);

    const terminationDeadline = Date.now() + 4000;

    while (calls.length === operationsBeforeTermination) {
        if (Date.now() >= terminationDeadline) throw new Error("Termination did not reach IPC.");

        await new Promise(resolve => setTimeout(resolve, 20));
    }

    assert(calls.length === operationsBeforeTermination + 1,
        "Duplicate termination request reached IPC.");

    assert(calls.at(-1)?.id === "terminate-after-eof" &&
        calls.at(-1)?.action === "terminate", "Termination targeted the wrong session.");

    snapshot("terminate-after-eof", "update", "TERMINATION SETTLING", {
        canTerminate: false,
        terminationRequested: true,
        inputOpen: false,
        inputClosedReason: "Interactive tool termination requested."
    });

    await check("Terminating processes remain visible until settlement", `
        await until(() => $("interactiveProcessOutput").textContent === "TERMINATION SETTLING",
            "Settlement output missing.");

        assert(!$("interactiveProcessPanel").hidden, "Terminal hid before process settlement.");
        assert($("interactiveProcessTerminate").disabled, "Termination was reenabled.");
        assert(!$("interactiveProcessStop").disabled, "Whole-run Stop unavailable.");
    `);

    snapshot("terminate-after-eof", "close", "TERMINATED", {
        canTerminate: false,
        terminationRequested: true
    });

    await check("Terminated tools hide automatically and retain readable output", `
        await until(() => $("interactiveProcessOutput").textContent === "TERMINATED",
            "Final termination transcript missing.");

        assert($("interactiveProcessPanel").hidden, "Terminated popup remains open.");
        assert($("interactiveProcessTerminate").disabled, "Finished tool is terminable.");

        $("interactionButton").click();

        assert($("interactiveProcessOutput").textContent === "TERMINATED",
            "Terminated transcript could not be reopened.");

        assert($("interactiveProcessInput").disabled, "Completed process accepts input.");
        assert($("interactiveProcessStop").disabled, "Completed process accepts Stop.");

        $("interactiveProcessHide").click();
    `);

    snapshot("after-termination", "open", "Next process: ", {
        canTerminate: true,
        terminationRequested: false,
        promptReason: "input-label"
    });

    await check("Subsequent Agent tools have independent termination state", `
        await until(() => !$("interactiveProcessPanel").hidden &&
            $("interactiveProcessOutput").textContent === "Next process: ",
            "Subsequent tool did not open.");

        assert(!$("interactiveProcessTerminate").disabled, "Previous termination blocks new tool.");
        assert(!$("interactiveProcessInput").disabled, "New tool cannot receive input.");
        assert($("interactiveProcessState").textContent === "Stdin open",
            "Previous termination status leaked into new tool.");
    `);

    snapshot("after-termination", "close", "NEXT PROCESS FINISHED");

    await execute(`window.popupTest.until(
        () => document.getElementById("interactiveProcessOutput").textContent === "NEXT PROCESS FINISHED",
        "Subsequent process did not finish."
    )`);

    await execute("window.InteractiveProcess.beginRun(true)");

    snapshot("unlimited-deadline", "open", "Enter value: ", {
        deadline: null,
        promptReason: "input-label"
    });

    await check("Unlimited sections do not display deadline controls", `
        await until(() => !$("interactiveProcessPanel").hidden, "Unlimited session missing.");

        assert($("interactiveProcessDeadline").hidden, "Unlimited section exposes timeout controls.");
        assert($("interactiveDeadlineToggle").disabled, "Unlimited section permits pause.");
    `);

    snapshot("unlimited-deadline", "close", "UNLIMITED FINISHED");

    const clock = createSectionDeadline(60000, {
        now: () => deadlineTime
    });

    deadlines.set("deadline", clock);

    snapshot("deadline", "open", "Enter value: ", {
        deadline: clock.snapshot(),
        promptReason: "input-label",
        canTerminate: true
    });

    await check("Finite sections display backend deadline state", `
        await until(() => !$("interactiveProcessDeadline").hidden, "Deadline controls missing.");

        assert($("interactiveDeadlineStatus").textContent === "Timeout · 01:00 remaining",
            "Wrong initial countdown.");

        assert($("interactiveDeadlineAllowance").textContent === "Pause allowance: 15:00",
            "Wrong initial pause allowance.");

        assert(!$("interactiveDeadlineToggle").disabled, "Pause unavailable.");
    `);

    deadlineTime += 5000;

    await check("Deadline countdown updates without any process output", `
        await until(() => $("interactiveDeadlineStatus").textContent === "Timeout · 00:55 remaining",
            "Countdown did not refresh.");
    `);

    await check("Pausing the deadline leaves the process and input active", `
        $("interactiveDeadlineToggle").click();

        await until(() => $("interactiveDeadlineToggle").textContent === "Resume timeout",
            "Pause request did not settle.");

        assert($("interactiveDeadlineStatus").textContent === "Timeout paused · 00:55 remaining",
            "Remaining time was not preserved.");

        assert(!$("interactiveProcessInput").disabled, "Pause disabled process input.");
        assert(!$("interactiveProcessStop").disabled, "Pause disabled Stop.");
        assert(!$("interactiveProcessTerminate").disabled, "Pause disabled termination.");
    `);

    assert(clock.snapshot().paused, "Renderer pause did not affect backend clock.");

    deadlineTime += 5000;

    await check("Pause allowance decreases while execution time stays frozen", `
        await until(() => $("interactiveDeadlineAllowance").textContent === "Pause allowance: 14:55",
            "Suspension allowance did not refresh.");

        assert($("interactiveDeadlineStatus").textContent === "Timeout paused · 00:55 remaining",
            "Execution deadline consumed paused time.");

        $("interactiveProcessHide").click();
    `);

    const countBeforeHiddenWait = calls.filter(call =>
        call.id === "deadline" && call.action === "deadline-state").length;

    await new Promise(resolve => setTimeout(resolve, 750));

    assert(calls.filter(call => call.id === "deadline" &&
        call.action === "deadline-state").length === countBeforeHiddenWait,
        "Hidden terminal continued polling its deadline.");

    assert(clock.snapshot().paused, "Hiding implicitly resumed the deadline.");

    await check("Reopening a paused process retains its deadline state", `
        $("interactionButton").click();

        await until(() => !$("interactiveProcessDeadline").hidden, "Deadline did not reopen.");

        assert($("interactiveDeadlineToggle").textContent === "Resume timeout",
            "Reopening lost the pause state.");

        $("interactiveDeadlineToggle").click();

        await until(() => $("interactiveDeadlineToggle").textContent === "Pause timeout",
            "Resume request did not settle.");
    `);

    assert(!clock.snapshot().paused, "Explicit resume did not affect backend clock.");

    await check("The same section can reuse its remaining suspension allowance", `
        $("interactiveDeadlineToggle").click();

        await until(() => $("interactiveDeadlineToggle").textContent === "Resume timeout",
            "Second pause failed.");
    `);

    deadlineTime += 895000;

    await check("Exhausted pause allowance resumes the deadline without output", `
        await until(() => $("interactiveDeadlineToggle").textContent === "Pause timeout" &&
            $("interactiveDeadlineToggle").disabled, "Allowance exhaustion was not reflected.");

        assert($("interactiveDeadlineAllowance").textContent === "Pause allowance: 00:00",
            "Exhausted allowance was not displayed.");

        assert($("interactiveDeadlineStatus").textContent === "Timeout · 00:55 remaining",
            "Automatic resumption changed remaining execution time.");
    `);

    snapshot("deadline", "close", "DEADLINE FINISHED", {
        deadline: null
    });

    const rejectedClock = createSectionDeadline(60000, {
        now: () => deadlineTime
    });

    deadlines.set("deadline-reject", rejectedClock);

    snapshot("deadline-reject", "open", "Enter value: ", {
        deadline: rejectedClock.snapshot(),
        promptReason: "input-label"
    });

    await check("Rejected pause requests leave the deadline and input usable", `
        await until(() => !$("interactiveProcessDeadline").hidden, "Deadline unavailable.");

        $("interactiveDeadlineToggle").click();

        await until(() => !$("interactiveProcessError").hidden, "Pause failure was not displayed.");

        assert($("interactiveProcessError").textContent.includes("Simulated pause failure"),
            "Incorrect pause error.");

        assert(!$("interactiveDeadlineToggle").disabled, "Pause could not be retried.");
        assert(!$("interactiveProcessInput").disabled, "Rejected pause disabled input.");
    `);

    assert(!rejectedClock.snapshot().paused, "Rejected pause modified the clock.");

    snapshot("deadline-reject", "close", "REJECTED DEADLINE FINISHED");

    const delayedClock = createSectionDeadline(60000, {
        now: () => deadlineTime
    });

    deadlines.set("deadline-delayed", delayedClock);

    snapshot("deadline-delayed", "open", "Enter value: ", {
        deadline: delayedClock.snapshot(),
        promptReason: "input-label"
    });

    const readDeadline = Date.now() + 4000;

    while (!pendingReply) {
        if (Date.now() >= readDeadline) throw new Error("Delayed deadline read did not reach IPC.");

        await new Promise(resolve => setTimeout(resolve, 20));
    }

    snapshot("deadline-delayed", "close", "DELAYED DEADLINE FINISHED");

    snapshot("after-deadline", "open", "Enter another value: ", {
        deadline: null,
        promptReason: "input-label"
    });

    await check("A new process does not inherit the previous timeout controls", `
        await until(() => $("interactiveProcessOutput").textContent === "Enter another value: ",
            "New session missing.");

        assert($("interactiveProcessDeadline").hidden, "Previous deadline leaked into successor.");
    `);

    pendingReply({
        ok: true,
        deadline: {
            finite: true,
            paused: true,
            remainingMs: 5000,
            pauseRemainingMs: 100000
        }
    });

    pendingReply = null;

    await check("Late deadline responses cannot modify a later process", `
        await new Promise(resolve => setTimeout(resolve, 100));

        assert($("interactiveProcessDeadline").hidden, "Late deadline response was accepted.");
        assert(!$("interactiveProcessInput").disabled, "Late deadline response blocked input.");
    `);

    snapshot("after-deadline", "close", "AFTER DEADLINE FINISHED");

    await execute(`window.popupTest.until(
        () => document.getElementById("interactiveProcessOutput").textContent === "AFTER DEADLINE FINISHED",
        "Final deadline fixture did not finish."
    )`);

    await check("Completed interaction archives open in a separate read-only History viewer", `
        window.RunHistory.start({
            mode: "shell",
            cwd: "C:/archived-root",
            input: "historical command"
        });

        window.RunHistory.finish({
            code: 0,
            signal: null,
            interactionArchive: {
                sessions: [{
                    id: "history-transcript-test",
                    mode: "shell",
                    identity: {
                        toolName: "shell",
                        cwd: "C:/archived-root"
                    },
                    transcript: "Historical answer\\r\\n<literal text>\\r\\n",
                    omittedChars: 17
                }],
                omittedSessions: 2
            }
        });

        const button = document.querySelector('[data-history-transcript="history-transcript-test"]');

        assert(button, "History transcript button missing.");

        const root = $("rootFolder").value;
        const liveOutput = $("interactiveProcessOutput").textContent;

        button.click();

        const viewer = document.querySelector(".history-transcript-viewer[open]");

        assert(viewer, "Historical transcript viewer did not open.");
        assert(viewer.querySelector("pre").textContent === "Historical answer\\r\\n<literal text>\\r\\n",
            "Historical transcript content changed.");

        assert(!viewer.querySelector("input, textarea, form"), "Historical viewer exposes live input.");
        assert(viewer.querySelectorAll("button").length === 2, "Unexpected historical process controls.");

        assert(viewer.textContent.includes("C:/archived-root"), "Original root missing.");
        assert(viewer.textContent.includes("17 earlier transcript characters omitted"),
            "Transcript truncation notice missing.");

        assert($("rootFolder").value === root, "Viewing transcript changed the selected root.");
        assert($("interactiveProcessOutput").textContent === liveOutput,
            "Viewing transcript replaced the live interactive terminal.");

        viewer.querySelector(".history-transcript-header button").click();
        assert(!viewer.open, "Historical viewer did not close.");
    `);

    await execute("window.InteractiveProcess.beginRun(true)");

    snapshot("live-with-history", "open", "Current process: ", {
        promptReason: "input-label",
        canTerminate: true
    });

    await check("Historical viewing cannot acquire or replace an active process capability", `
        await until(() => !$("interactiveProcessPanel").hidden &&
            $("interactiveProcessOutput").textContent === "Current process: ",
            "Live process is unavailable.");

        const input = $("interactiveProcessInput");
        input.value = "unsent draft";

        document.querySelector('[data-history-transcript="history-transcript-test"]').click();

        const viewer = document.querySelector(".history-transcript-viewer[open]");

        assert(viewer, "Could not reopen the historical transcript.");
        assert(!$("interactiveProcessPanel").hidden, "Historical viewing hid the current terminal.");
        assert(!input.disabled, "Historical viewing disabled live input.");
        assert(input.value === "unsent draft", "Historical viewing changed pending input.");

        assert($("interactiveProcessOutput").textContent === "Current process: ",
            "Historical transcript replaced the current process output.");

        viewer.querySelector(".history-transcript-header button").click();

        assert(input.value === "unsent draft", "Closing historical viewer lost pending input.");
    `);

    snapshot("live-with-history", "close", "LIVE PROCESS FINISHED");

    await execute(`window.popupTest.until(
        () => document.getElementById("interactiveProcessOutput").textContent === "LIVE PROCESS FINISHED",
        "Live History fixture did not finish."
    )`);

    await check("Ordinary next run clears the old interactive session", `
        window.InteractiveProcess.beginRun(false);
        assert($("interactiveProcessPanel").hidden, "Old popup remains open.");
        assert($("interactionButton").disabled, "Old session is reopenable.");
        assert($("interactiveProcessOutput").textContent === "", "Old transcript retained.");
        assert($("interactiveProcessInput").value === "", "Old input retained.");
    `);

    snapshot("late", "open", "UNEXPECTED OPEN");

    await check("Disabled interaction ignores unsolicited session events", `
        await new Promise(resolve => setTimeout(resolve, 100));
        assert($("interactiveProcessPanel").hidden, "Unsolicited session opened popup.");
        assert($("interactionButton").disabled, "Unexpected session attached.");
    `);

    await check("Non-interactive override explicitly forwards closed-input policy", `
        const controller = window.InteractiveProcess;
        const policy = $("executionInputPolicy");

        policy.value = "closed";
        controller.beginRun(controller.isEnabled());

        assert(!controller.isEnabled(), "Closed-input policy is not active.");
        assert($("interactiveProcessPanel").hidden, "Non-interactive run opened popup.");

        const result = await window.copyTerminal.start("agent", "closed fixture", "C:/fixture", controller.isEnabled());

        assert(result.ok, "Non-interactive execution request failed.");
    `);

    assert(calls.at(-1)?.type === "start" &&
        calls.at(-1)?.mode === "agent" &&
        calls.at(-1)?.nativeInteraction === false,
        "Explicit non-interactive override was not forwarded.");

    console.log("INTERACTION_POPUP_BROWSER_TESTS_PASSED=46");
    win.destroy();
}

app.whenReady().then(main).then(
    () => app.exit(0),
    error => {
        console.error(error.stack || error);
        app.exit(1);
    }
);