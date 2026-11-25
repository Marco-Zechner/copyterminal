const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const agent = require("../../agent");

const profile = process.env.COPYTERMINAL_EDITOR_TEST_PROFILE;

if (!profile) {
    throw new Error("An isolated workspace test profile is required.");
}

app.setPath("userData", profile);

const shellPrefix = "$value = 42";
const shellRaw = "Write-Output $value\r\n";
const shellSuffix = 'Write-Output "Highlighting works!"';

const agentPrefix = "@agent-start";
const agentBody = [
    '~~:section title="Workspace verification"',
    "~~:echo hello",
    "~~:git status --short"
].join("\n");

const agentSuffix = "@agent-end";

const clipboard = [
    shellRaw,
    agentBody + "\n" + agentSuffix
];

const runs = [];
const parsedSources = [];

ipcMain.handle("app:info", () => ({
    version: "workspace-test",
    startedAt: "isolated test"
}));

ipcMain.handle("global-ignore:load", () => ({
    ok: true,
    text: "",
    revision: "test"
}));

ipcMain.handle("read-text", () => {
    if (!clipboard.length) throw new Error("Unexpected clipboard request.");
    return clipboard.shift();
});

ipcMain.handle("agent:parse", (_event, source) => {
    parsedSources.push(source);
    return agent.parse(source);
});

ipcMain.handle("terminal:start", (event, request) => {
    runs.push(request);

    const sender = event.sender;

    setTimeout(() => {
        if (sender.isDestroyed()) return;

        sender.send("terminal:output", {
            text: "Simulated execution completed.\r\n",
            stream: request.mode
        });

        sender.send("terminal:exit", {
            code: 0,
            signal: null
        });
    }, 30);

    return { ok: true };
});

async function verifyWorkspace(data) {
    const $ = id => document.getElementById(id);
    const results = [];
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message, timeout = 4000) {
        const start = performance.now();

        while (!predicate()) {
            if (performance.now() - start > timeout) {
                throw new Error(`${message}\nCurrent status: ${$("status").textContent}`);
            }

            await sleep(20);
        }
    }

    function setEditor(id, source) {
        const editor = $(id);

        LineEditor.setValue(editor, source);
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    function value(id) {
        return LineEditor.getValue($(id));
    }

    function combined(rawId) {
        return HighlightProjection.projectSources({
            prefix: value("inputPrefix"),
            raw: value(rawId),
            suffix: value("inputSuffix")
        }).source;
    }

    function hasToken(id, token) {
        return !!LineEditor.getContainer($(id)).querySelector(`.syntax-${token}`);
    }

    function ready(id) {
        return LineEditor.getContainer($(id)).classList.contains("syntax-ready");
    }

    function showRegion(id) {
        const region = $(id);

        if (region.dataset.collapsed === "true") {
            region.querySelector(".stack-block-title").click();
        }
    }

    async function check(name, operation) {
        await operation();
        results.push(name);
    }

    await until(() => $("globalIgnoreStatus").dataset.state === "success",
        "Workspace initialization failed.");

    assert(window.Prism?.languages.powershell, "Production PowerShell grammar missing.");
    assert(window.DocumentHighlight, "Production document controller missing.");
    assert(typeof window.require === "undefined", "Renderer Node integration enabled.");

    showRegion("inputPrefixBlock");
    showRegion("inputSuffixBlock");

    await check("Shell paste and execution preserve the complete exact source", async () => {
        setEditor("inputPrefix", data.shellPrefix);
        setEditor("inputSuffix", data.shellSuffix);

        $("pasteButton").click();

        await until(() => value("inputText") === data.shellRaw,
            "Shell paste did not preserve source.");

        const expected = data.shellPrefix + "\n" + data.shellRaw + data.shellSuffix;

        equal(combined("inputText"), expected, "Combined Shell input");

        await until(() => ready("inputPrefix") && ready("inputText") && ready("inputSuffix"),
            "Shell highlighting did not reach every input region.");

        assert(hasToken("inputPrefix", "variable"), "Missing prefix variable token.");

        $("runButton").click();

        await until(() => $("status").textContent === "Finished · exit 0",
            "Simulated Shell execution did not finish.");

        assert($("outputText").value.includes("Simulated execution completed."),
            "Shell output was not displayed.");
    });

    await check("malformed Agent boundary is reported without executing tools", async () => {
        $("agentMode").click();

        setEditor("inputPrefix", data.agentPrefix);

        $("pasteButton").click();

        await until(() => value("agentRawInput") === data.agentBody + "\n" + data.agentSuffix,
            "Agent paste did not preserve source.");

        // The previous Shell suffix remains shared until Task 12.6.
        // A virtual separator now prevents it corrupting the Agent marker.
        equal(value("inputSuffix"), data.shellSuffix,
            "Expected the current shared-fragment behavior.");

        const valid = await window.copyTerminal.parseAgentInput(combined("agentRawInput"));

        assert(valid.ok, "Separate suffix unexpectedly corrupted the closing marker.");

        // Introduce a genuinely malformed marker inside one stored region.
        // Region joining must not repair malformed source inside an editor.
        setEditor("agentRawInput", data.agentBody + "\n" + data.agentSuffix + "invalid");

        $("toolsInputMode").click();

        await until(() => $("status").textContent === "Agent syntax error",
            "Malformed Agent input did not produce a diagnostic.");

        assert($("outputText").value.includes("Missing @agent-end marker."),
            "Expected closing marker diagnostic.");

        assert($("outputText").value.includes(data.agentSuffix + "invalid"),
            "Diagnostic does not identify the malformed source line.");

        assert($("toolsInputMode").getAttribute("aria-pressed") === "false",
            "Invalid source unexpectedly entered Tools view.");

        equal(combined("agentRawInput"),
            data.agentPrefix + "\n" + data.agentBody + "\n" + data.agentSuffix + "invalid\n" + data.shellSuffix,
            "Validation modified the invalid source.");
    });

    await check("split Agent markers correctly highlight the complete workspace", async () => {
        setEditor("agentRawInput", data.agentBody);
        setEditor("inputSuffix", data.agentSuffix);

        showRegion("inputPrefixBlock");
        showRegion("inputSuffixBlock");

        await until(() =>
            hasToken("inputPrefix", "agent-boundary") &&
            hasToken("agentRawInput", "agent-directive") &&
            hasToken("agentRawInput", "agent-tool") &&
            hasToken("inputSuffix", "agent-boundary"),
            "Agent syntax context did not cross the workspace regions.");

        equal(combined("agentRawInput"),
            data.agentPrefix + "\n" + data.agentBody + "\n" + data.agentSuffix,
            "Highlighting changed combined Agent source.");

        for (const id of ["inputPrefix", "agentRawInput", "inputSuffix"]) {
            const mirror = LineEditor.getContainer($(id))
                .querySelector(".line-editor-highlight-content");

            equal(mirror.textContent, $(id).value, `Overlay differs from ${id}`);
        }
    });

    await check("rendered tool edits survive conversion back to exact Raw source", async () => {
        $("toolsInputMode").click();

        await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
            "Corrected Agent input could not enter Tools view.");

        const module = Array.from($("agentInputArea").querySelectorAll(".agent-module"))
            .find(element => element.querySelector(".agent-module-header")
                ?.textContent.startsWith("--- echo"));

        assert(module, "Rendered echo tool missing.");

        module.querySelector(".agent-module-header").click();

        const editor = module.querySelector("textarea");

        equal(LineEditor.getValue(editor), "hello", "Initial echo payload");

        editor.setSelectionRange(5, 5);

        editor.dispatchEvent(new InputEvent("beforeinput", {
            inputType: "insertText",
            bubbles: true,
            cancelable: true
        }));

        editor.setRangeText(" edited", 5, 5, "end");

        editor.dispatchEvent(new InputEvent("input", {
            inputType: "insertText",
            bubbles: true
        }));

        $("rawInputMode").click();

        await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
            "Unable to return to Raw view.");

        const editedBody = data.agentBody.replace("~~:echo hello", "~~:echo hello edited");

        equal(value("inputPrefix"), data.agentPrefix, "Prefix changed during serialization");
        equal(value("agentRawInput"), editedBody, "Rendered edit was lost");
        equal(value("inputSuffix"), data.agentSuffix, "Suffix changed during serialization");

        $("toolsInputMode").click();

        await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
            "Edited source could not be reparsed.");

        const echo = Array.from($("agentInputArea").querySelectorAll("textarea"))
            .find(area => LineEditor.getValue(area) === "hello edited");

        assert(echo, "Reparsed rendered echo payload is incorrect.");

        $("rawInputMode").click();

        await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
            "Unable to return to Raw after reparsing.");
    });

    await check("Agent Run prepares the same source used by highlighting and Tools", async () => {
        $("runButton").click();

        await until(() => $("status").textContent === "Finished · exit 0",
            "Simulated Agent execution did not finish.");

        assert($("outputText").value.includes("Simulated execution completed."),
            "Agent output was not displayed.");

        equal(combined("agentRawInput"),
            data.agentPrefix + "\n" + data.agentBody.replace("~~:echo hello", "~~:echo hello edited") + "\n" + data.agentSuffix,
            "Agent execution preparation changed source.");
    });

    return results;
}

app.whenReady().then(async () => {
    const window = new BrowserWindow({
        show: false,
        width: 1200,
        height: 850,
        webPreferences: {
            preload: path.join(__dirname, "../../ui/preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });

    try {
        await window.loadFile(path.join(__dirname, "../../ui/index.html"));

        const data = {
            shellPrefix, shellRaw, shellSuffix,
            agentPrefix, agentBody, agentSuffix
        };

        const results = await window.webContents.executeJavaScript(
            `(${verifyWorkspace.toString()})(${JSON.stringify(data)})`
        );

        // Validate the actual IPC requests, not only the visible UI.
        assert.equal(clipboard.length, 0);
        assert.equal(runs.length, 2, "Expected exactly two execution requests");

        assert.equal(runs[0].mode, "shell");
        assert.equal(runs[0].input, shellPrefix + "\n" + shellRaw + shellSuffix);

        const malformed = agentPrefix + "\n" + agentBody + "\n" + agentSuffix + "invalid\n" + shellSuffix;
        const corrected = agentPrefix + "\n" + agentBody + "\n" + agentSuffix;
        const edited = corrected.replace("~~:echo hello", "~~:echo hello edited");

        assert.ok(parsedSources.includes(malformed));
        assert.ok(parsedSources.includes(corrected));
        assert.equal(parsedSources.at(-1), edited);

        assert.equal(runs[1].mode, "agent");
        assert.deepEqual(runs[1].input, agent.parse(edited).modules);

        results.push("IPC payloads match exact source and invalid input never starts a run");

        for (const result of results) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        fs.writeSync(1, `WORKSPACE_BROWSER_TESTS_PASSED=${results.length}\n`);

        window.destroy();
        app.exit(0);
    } catch (error) {
        fs.writeSync(2, `${error.stack ?? error}\n`);

        if (!window.isDestroyed()) window.destroy();

        app.exit(1);
    }
}).catch(error => {
    fs.writeSync(2, `${error.stack ?? error}\n`);
    app.exit(1);
});