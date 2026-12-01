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

// Use the production markup and CSS, but isolate the popup controller
// from unrelated workspace initialization for deterministic IPC tests.
const source = fs.readFileSync(path.join(uiDirectory, "index.html"), "utf8");

const fixture = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace("<head>", `<head><base href="${pathToFileURL(uiDirectory + path.sep).href}">`)
    .replace("</body>", '<script src="interactive-process.js"></script></body>');

fs.writeFileSync(fixturePath, fixture, "utf8");

const calls = [];
let owner = null;
let pendingReply = null;

ipcMain.handle("root:load", () => ({
    ok: true, path: profile, source: "default"
}));

ipcMain.handle("terminal:start", (event, request) => {
    owner = event.sender;
    calls.push({ type: "start", ...request });
    return { ok: true };
});

ipcMain.handle("terminal:interaction-operation", async (event, request) => {
    if (event.sender !== owner) {
        return { ok: false, error: "Wrong sender" };
    }

    calls.push({ ...request });

    if (request.value === "DELAYED\r\n") {
        return new Promise(resolve => { pendingReply = resolve; });
    }

    if (request.value === "REJECT\r\n") {
        return { ok: false, error: "Simulated write failure" };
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
    assert(panel.hidden, "Popup should start hidden.");
    assert($("interactionButton").disabled, "Interaction must start disabled.");
    assert(!$("interactiveRunOption").checked, "Interaction must be opt-in.");

    controller.setOptionDisabled(true);
    assert($("interactiveRunOption").disabled, "Activation option was not locked.");
    controller.setOptionDisabled(false);

    $("interactiveRunOption").checked = true;
    controller.beginRun(controller.isEnabled());

    await api.start("shell", "fixture", "C:/fixture", true);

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

    snapshot("first", "open", "FIRST> ");

    await check("Popup opens for an explicitly interactive process", `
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

    snapshot("first", "update", "FIRST> Additional output");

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

    assert(calls.at(-1)?.id === "first" && calls.at(-1)?.value === "19\r\n" &&
        calls.at(-1)?.echo === true, "Incorrect line submission or echo option.");

    await check("Empty input submits an actual newline", `
        submit("");
        await until(() => !$("interactiveProcessSend").disabled, "Empty input did not settle.");
    `);

    assert(calls.at(-1)?.value === "\r\n", "Empty line not submitted.");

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

    assert(calls.at(-1)?.value === "private\r\n" && calls.at(-1)?.echo === false,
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
        $("interactiveProcessInput").value = "new draft";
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

    await check("Finished transcript remains readable with all operations disabled", `
        await until(() => $("interactiveProcessOutput").textContent === "FINAL OUTPUT", "Final output missing.");
        assert($("interactiveProcessSend").disabled, "Finished process accepts input.");
        assert($("interactiveProcessEOF").disabled, "Finished process accepts EOF.");
        assert($("interactiveProcessStop").disabled, "Finished process accepts Stop.");
        window.InteractiveProcess.finishRun();
        $("interactiveProcessHide").click();
        $("interactionButton").click();
        assert($("interactiveProcessOutput").textContent === "FINAL OUTPUT", "Final transcript lost.");
    `);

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

    console.log("INTERACTION_POPUP_BROWSER_TESTS_PASSED=20");
    win.destroy();
}

app.whenReady().then(main).then(
    () => app.exit(0),
    error => {
        console.error(error.stack || error);
        app.exit(1);
    }
);