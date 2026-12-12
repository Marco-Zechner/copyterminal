const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const agent = require("../../agent");
const hotfix = require("../../agent/hotfix");
const hotfixRequests = [];

const profile = process.env.COPYTERMINAL_EDITOR_TEST_PROFILE;

if (!profile) {
    throw new Error("An isolated workspace test profile is required.");
}

app.setPath("userData", profile);

const { createSettingsConfig } = require("../../settings-config");
const settingsFile = path.join(profile, "menu-settings.json");
const menuSettingsConfig = createSettingsConfig(settingsFile);

ipcMain.handle("menu-settings:load", () => ({
    ok: true, settings: menuSettingsConfig.load()
}));

ipcMain.handle("menu-settings:save", (_event, patch) => ({
    ok: true, settings: menuSettingsConfig.save(patch)
}));

// Real permission management services, isolated from the user's
// application configuration. Only the native directory picker is stubbed.
const rootFixtureFs = require("node:fs");
const {
    createAllowedRootsConfig, createRootAuthorization
} = require("../../allowed-roots");

const { createRootPermissionActions } = require("../../root-permission-actions");

const fixturePermanentRoot = path.join(profile, "permanent-root-fixture");
const fixtureTemporaryRoot = path.join(profile, "temporary-root-fixture");

rootFixtureFs.mkdirSync(fixturePermanentRoot);
rootFixtureFs.mkdirSync(fixtureTemporaryRoot);

const fixtureAllowedRootsConfig = createAllowedRootsConfig(
    path.join(profile, "allowed-roots.json")
);

const fixtureRootAuthorization = createRootAuthorization({
    config: fixtureAllowedRootsConfig
});

fixtureRootAuthorization.grantTemporary(fixtureTemporaryRoot);

const { createRootConfig } = require("../../root-config");
const { createRootSession } = require("../../root-session");

const fixtureRootSession = createRootSession({
    rootConfig: createRootConfig(path.join(profile, "root-settings.json")),
    authorization: fixtureRootAuthorization,
    startupRoot: fixtureTemporaryRoot
});

ipcMain.handle("root:load", () => {
    try {
        return { ok: true, ...fixtureRootSession.load() };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

// Workspace scenarios use isolated and sometimes synthetic project
// directories. Real repository tracking is covered by dedicated tests.
ipcMain.handle("git-tracking:get", () => ({ ok: true, tracking: null }));

ipcMain.handle("root:save", (_event, directory) => {
    try {
        return { ok: true, path: fixtureRootSession.selectManual(directory) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

const fixturePermissionActions = createRootPermissionActions({
    config: fixtureAllowedRootsConfig,
    authorization: fixtureRootAuthorization,
    chooseDirectory: async () => fixturePermanentRoot
});

ipcMain.handle("allowed-roots:load", () => fixturePermissionActions.load());

ipcMain.handle("allowed-roots:add-permanent",
    () => fixturePermissionActions.addPermanent());

ipcMain.handle("allowed-roots:remove", (_event, request) =>
    fixturePermissionActions.remove(request.scope, request.directory));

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
    [agentPrefix, agentBody, agentSuffix].join("\n"),
    shellRaw,
    agentBody + "\n" + agentSuffix
];

const runs = [];
const parsedSources = [];
const parsedSourceAtRun = [];

ipcMain.handle("app:info", () => ({
    version: "workspace-test",
    startedAt: "isolated test",
    runtime: { ...require("../../shell/runtime-metadata").describePlatform(process.platform), ok: true, version: "test-runtime" }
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

const { diagnoseAgent } = require("../../agent/diagnostics");

const diagnosticRequests = [];

ipcMain.handle("diagnostics:agent", (_event, source) => {
    diagnosticRequests.push({ mode: "agent", source });

    const result = diagnoseAgent(source);

    if (source.includes("HOTFIX_DELAY_VALIDATION")) {
        const delay = source.includes("validation deadline") ? 6500 : 1500;

        return new Promise(resolve => setTimeout(() => resolve(result), delay));
    }

    return result;
});

ipcMain.handle("diagnostics:shell", (_event, source) => {
    diagnosticRequests.push({ mode: "shell", source });

    if (source.includes("DIAGNOSTIC_TEST_UNAVAILABLE")) {
        return { ok: false, error: "Simulated validator unavailable." };
    }
    // Shell process behavior is covered by the actual PowerShell tests.
    // Keep repeated workspace edits fast and deterministic here.
    const marker = "DIAGNOSTIC_TEST_INVALID";
    const start = source.indexOf(marker);

    const result = {
        ok: true,
        diagnostics: start < 0 ? [] : [{
            severity: "error",
            code: "TEST_SHELL_SYNTAX",
            message: "Simulated Shell syntax error.",
            start, end: start + marker.length
        }],
        omitted: 0
    };

    if (source.includes("DIAGNOSTIC_TEST_INVALID_SLOW")) {
        return new Promise(resolve => setTimeout(() => resolve(result), 1600));
    }

    return result;
});

function parseWorkspaceAgent(source) {
    parsedSources.push(source);

    const parsed = agent.parse(source);

    if (source.includes("~~:echo hello edited")) {
        return new Promise(resolve => setTimeout(() => resolve(parsed), 100));
    }

    return parsed;
}

ipcMain.handle("agent:parse", (_event, source) => parseWorkspaceAgent(source));

let workspacePreparation = null;
let workspacePreparationSequence = 0;

ipcMain.handle("agent:prepare", async (event, source) => {
    workspacePreparation = null;

    const parsed = await parseWorkspaceAgent(source);

    if (!parsed.ok) return parsed;

    const id = `workspace-preparation-${++workspacePreparationSequence}`;

    workspacePreparation = { id, source, owner: event.sender };

    return { ...parsed, preparationId: id, toolBindings: [] };
});

ipcMain.handle("hotfix:parse", (_event, source) => hotfix.parse(source));
ipcMain.handle("hotfix:extract", (_event, source) => hotfix.extract(source));

ipcMain.handle("hotfix:start", (event, request) => {
    hotfixRequests.push({ ...request });

    const sender = event.sender;

    return hotfix.start({
        input: request.input,
        agentSource: request.agentSource,

        onOutput(value, metadata) {
            if (sender.isDestroyed()) return;

            sender.send("terminal:output", {
                ...metadata,
                text: String(value ?? ""),
                stream: metadata?.stream ?? "agent"
            });
        },

        onExit(result) {
            function deliver() {
                if (!sender.isDestroyed()) {
                    sender.send("terminal:exit", { ...result, mode: "hotfix" });
                }
            }

            // Only explicit concurrency fixtures delay publication.
            // The execution service and proposal remain unmodified.
            if (request.input.includes("~~:echo publication-window-stop-")) {
                setTimeout(deliver, 1500);
            } else if (request.input.includes("~~:echo publication-window-")) {
                setTimeout(deliver, 750);
            } else {
                deliver();
            }
        }
    });
});

const hotfixStopFailures = [];

ipcMain.handle("terminal:stop", () => {
    const input = hotfixRequests.at(-1)?.input ?? "";

    if (!hotfix.isActive() && input.includes("~~:echo publication-window-stop-")) {
        if (input.includes("~~:echo publication-window-stop-throw")) {
            hotfixStopFailures.push("throw");
            throw new Error("Simulated Stop IPC exception after worker settlement.");
        }

        if (input.includes("~~:echo publication-window-stop-reject")) {
            hotfixStopFailures.push("reject");
            return { ok: false, error: "Simulated settled worker Stop rejection." };
        }
    }

    return hotfix.stop();
});

const copiedOutput = [];
const copiedFiles = [];
const revealedFiles = [];

ipcMain.handle("show-file", async (_event, id) => {
    revealedFiles.push(id);

    await new Promise(resolve => setTimeout(resolve, 250));

    if (id === "clipboard-test-failure") {
        return { ok: false, error: "File changed or was replaced. Register the file again." };
    }

    if (!["clipboard-test-first", "clipboard-test-second"].includes(id)) {
        return { ok: false, error: "Unexpected registration identifier." };
    }

    return { ok: true };
});

ipcMain.handle("copy-file", async (_event, id) => {
    copiedFiles.push(id);

    await new Promise(resolve => setTimeout(resolve, 250));

    if (id === "clipboard-test-failure") {
        return { ok: false, error: "File changed or was replaced. Register the file again." };
    }

    if (!["clipboard-test-first", "clipboard-test-second"].includes(id)) {
        return { ok: false, error: "Unexpected registration identifier." };
    }

    return { ok: true };
});

const guideCopies = [];
ipcMain.handle("guide-prompt:copy", () => {
    const { copyGuidePrompt } = require("../../guide-prompt");
    return copyGuidePrompt({
        version: "workspace-test",
        runtime: { ...require("../../shell/runtime-metadata").describePlatform(process.platform), ok: true, version: "test-runtime" },
        copyText: async text => {
            guideCopies.push(text);
            return guideCopies.length === 1
                ? { ok: true }
                : { ok: false, error: "Fixture clipboard busy." };
        }
    });
});

ipcMain.handle("copy-text", (_event, text) => {
    copiedOutput.push(text);

    return { ok: true };
});

let workspaceFindStream = null;
let executionMonitorStream = null;

ipcMain.handle("terminal:execution-snapshot", event => {
    const stream = executionMonitorStream;

    if (!stream || stream.sender !== event.sender) {
        return { ok: true, snapshot: null, finishing: false };
    }

    return stream.read();
});

ipcMain.handle("terminal:execution-skip", (event, request) => {
    const stream = executionMonitorStream;

    if (!stream || stream.sender !== event.sender || stream.mode !== "agent") {
        return { ok: false, error: "No owned Agent monitor fixture." };
    }

    return stream.requestSkip(request);
});

ipcMain.handle("terminal:start", (event, request) => {
    if (request.mode === "agent") {
        assert.ok(workspacePreparation, "Agent Run bypassed preparation.");
        assert.equal(request.preparationId, workspacePreparation.id);
        assert.equal(request.input, workspacePreparation.source);
        assert.equal(event.sender, workspacePreparation.owner);

        workspacePreparation = null;

        const { preparationId, ...executionRequest } = request;

        runs.push(executionRequest);
    } else {
        runs.push(request);
    }
    parsedSourceAtRun.push(parsedSources.at(-1));

    const sender = event.sender;

    function sendOutput(text, metadata = {}) {
        if (!sender.isDestroyed()) {
            sender.send("terminal:output", { text, stream: request.mode, ...metadata });
        }
    }

    function finishOutput() {
        if (!sender.isDestroyed()) {
            sender.send("terminal:exit", { code: 0, signal: null });
        }
    }

    if (request.input.includes("monitor-browser-probe-")) {
        const { createMonitorFixture } = require("./execution-monitor-fixture");

        const stream = createMonitorFixture(request.mode, sender, () => {
            if (executionMonitorStream === stream) executionMonitorStream = null;
            finishOutput();
        });

        executionMonitorStream = stream;

        return { ok: true };
    }

    if (request.mode === "agent" && request.input.includes("~~:echo workspace-find-stream-fixture")) {
        // Unlike the existing timed fixture, output delivery is controlled
        // explicitly by the Find acceptance driver in the main process.
        workspaceFindStream = Object.freeze({ sendOutput, finishOutput });

        return { ok: true };
    }

    if (request.mode === "agent" && request.input.includes("~~:echo output-highlight-verification")) {
        const heading = "========== RUN OUTPUT ==========\r\n";
        const invocation = '2026.11.29 03:35:10.123 ~~:read path="example.js"\r\n';
        const code = "/* First line\r\nSecond line */\r\nconst answer = 42;\r\n";
        const ordinary = "Ordinary output 😀\r\n[Tool error] Literal example\r\n";
        const body = Array.from({ length: 60 }, (_, index) =>
            `Ordinary line ${index}\r\n`).join("");

        const status = " M example.js\r\nA  added.js\r\n D removed.js\r\n";
        const marker = "[BLANK_LINES count=8]\r\n";

        const outputOwner = {
            sectionId: "agent-section-0", toolId: "agent-tool-1"
        };

        setTimeout(() => {
            sendOutput("", {
                event: "section-start", sectionId: outputOwner.sectionId
            });

            sendOutput("", {
                event: "tool-start", ...outputOwner
            });
            sendOutput(heading + invocation, { kind: "structural" });

            sendOutput(code, { outputLanguage: "file:js" });

            sendOutput(ordinary + body);

            sendOutput("\x1b[3", { outputOwner });
        }, 30);

        setTimeout(() => {
            sendOutput("2mGreen output\x1b[0m\r\n", { outputOwner });

            sendOutput(status, { outputLanguage: "git-status" });

            sendOutput("\r\n".repeat(8), { processedText: "", outputOwner });

            sendOutput("", {
                outputOwner,
                processedText: marker,
                processedSpans: [{
                    start: 0, end: marker.length, kind: "compression"
                }]
            });

            sendOutput("[exec exit 0]\r\n", { kind: "structural" });
            sendOutput("[Tool error] Simulated failure detail\r\n", { kind: "structural" });

            sendOutput("", {
                event: "tool-end", ...outputOwner, status: "done"
            });

            sendOutput("", {
                event: "section-end", sectionId: outputOwner.sectionId,
                status: "done"
            });

            finishOutput();
        }, 1800);

        return { ok: true };
    }

    if (request.mode === "agent" && request.input.includes("~~:echo output-large-verification")) {
        const outputOwner = {
            sectionId: "agent-section-0", toolId: "agent-tool-1"
        };

        setTimeout(() => {
            sendOutput("", {
                event: "section-start", sectionId: outputOwner.sectionId
            });

            sendOutput("", {
                event: "tool-start", ...outputOwner
            });

            sendOutput("========== RUN OUTPUT ==========\r\n", {
                kind: "structural"
            });
        }, 30);

        setTimeout(() => {
            // Use normal-length lines to isolate the total document
            // size limit rather than triggering the single-line limit.
            const large = "x".repeat(100) + "\r\n";

            for (let index = 0; index < 25; index++) {
                sendOutput(large.repeat(100), { processedText: "", outputOwner });
            }

            sendOutput("", {
                event: "tool-end", ...outputOwner, status: "done"
            });

            // Processed output arrives after the originating tool ends.
            sendOutput("", {
                outputOwner,
                processedText: "…\r\n",
                processedSpans: [{ start: 0, end: 1, kind: "truncation" }]
            });

            sendOutput("[exec exit 0]\r\n", { kind: "structural" });

            sendOutput("", {
                event: "section-end", sectionId: outputOwner.sectionId,
                status: "done"
            });

            finishOutput();
        }, 2000);

        return { ok: true };
    }

    setTimeout(() => {
        if (sender.isDestroyed()) return;

        sender.send("terminal:output", {
            text: "Simulated execution completed.\r\n",
            processedText: request.mode === "agent"
                ? "Simulated execution completed.\r\nProcessed-only detail.\r\n"
                : "Simulated execution completed.\r\n",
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
    let shellHistoryOutput;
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
        window.__workspaceTestScenario = name;
        console.info("WORKSPACE_TEST_SCENARIO " + name);
        await operation();
        results.push(name);
    }

    await until(() => $("globalIgnoreStatus").dataset.state === "success",
        "Workspace initialization failed.");

    await until(() => $("menuSettingsStatus").dataset.state === "success",
        "Menu settings initialization failed.");

    assert(window.Prism?.languages.powershell, "Production PowerShell grammar missing.");
    assert(window.Prism?.languages.bash, "Production Bash grammar missing.");
    assert(["win32", "linux"].includes(window.copyTerminal.platform), "Native platform missing from preload.");
    equal($("shellMode").textContent, window.copyTerminal.platform === "linux" ? "Bash" : "Shell",
        "Incorrect native workspace label");
    equal($("inputText").placeholder, window.copyTerminal.platform === "linux"
        ? "Enter Bash commands..." : "Enter PowerShell commands...",
        "Incorrect native input placeholder");
    if (window.copyTerminal.platform === "linux") {
        assert(document.querySelector(".interactive-run-option").title.includes("native Bash exit semantics"),
            "Linux execution input policy does not describe Bash");
    }
    assert(window.DocumentHighlight, "Production document controller missing.");
    assert(typeof window.require === "undefined", "Renderer Node integration enabled.");

    showRegion("inputPrefixBlock");
    showRegion("inputSuffixBlock");

    await check("Wrong-mode detection warns without modifying or executing input", async () => {
        const button = $("agentMode");
        const shell = $("shellMode");
        const originalTitle = button.title;

        const batch = [data.agentPrefix, data.agentBody, data.agentSuffix].join("\n");

        function warned() {
            return button.classList.contains("wrong-mode-warning");
        }

        async function expectWarning() {
            await until(warned, "Likely Agent input did not highlight Agent mode");

            equal(shell.getAttribute("aria-pressed"), "true",
                "Detection automatically switched execution mode");

            equal(button.getAttribute("aria-pressed"), "false",
                "Warning was confused with selected mode");

            assert(button.title.includes(window.copyTerminal.platform === "linux" ? "Bash mode" : "Shell mode"),
                "Wrong-mode warning did not explain its purpose");

            assert(!$("runButton").disabled,
                "Advisory warning unexpectedly disabled Shell execution");
        }

        async function expectNoWarning() {
            await sleep(WrongMode.DEBOUNCE_MS + 100);

            assert(!warned(), "Unexpected or stale wrong-mode warning");

            equal(button.title, originalTitle,
                "Cleared warning did not restore the original tooltip");
        }

        setEditor("inputPrefix", "");
        setEditor("inputSuffix", "");

        $("pasteButton").click();

        await until(() => value("inputText") === batch,
            "Agent content was not pasted into Shell");

        await expectWarning();

        equal(value("inputText"), batch,
            "Warning modified the pasted source");

        // Explicit mode switching is allowed, but must not transfer
        // or modify either mode's independently retained input.
        const agentBefore = value("agentRawInput");

        button.click();

        equal(button.getAttribute("aria-pressed"), "true",
            "Could not manually select Agent mode");

        assert(!warned(), "Warning remained active in Agent mode");

        equal(value("agentRawInput"), agentBefore,
            "Wrong-mode detection transferred Shell input into Agent");

        shell.click();

        equal(value("inputText"), batch,
            "Switching modes discarded Shell input");

        await expectWarning();

        // Detect an incomplete batch.
        setEditor("inputText", data.agentPrefix + "\n" + data.agentBody);

        await expectWarning();

        // Detect across all three independent regions.
        setEditor("inputPrefix", data.agentPrefix);
        setEditor("inputText", data.agentBody);
        setEditor("inputSuffix", data.agentSuffix);

        await expectWarning();

        equal(combined("inputText"), batch,
            "Fragment-based detection changed the effective source");

        // Invalidated batches remain recognizable.
        setEditor("inputText", AgentProtocol.INVALID_MARKER + "\n" + data.agentBody);

        await expectWarning();

        // Literal script content is not protocol structure,
        // including multiline literals spanning the regions.
        const linux = window.copyTerminal.platform === "linux";
        setEditor("inputPrefix", linux ? "cat <<'AGENT_EXAMPLE'" : "$example = @'");
        setEditor("inputText", batch);
        setEditor("inputSuffix", linux ? "AGENT_EXAMPLE" : "'@");

        await expectNoWarning();

        setEditor("inputPrefix", "");
        setEditor("inputSuffix", "");
        setEditor("inputText", "Get-Location");

        await expectNoWarning();

        setEditor("inputText", batch);

        await expectWarning();

        setEditor("inputText", "");

        assert(!warned(), "Deleting the source retained a stale warning");

        await expectNoWarning();
    });

    await check("Shell paste and execution preserve the complete exact source", async () => {
        if (window.copyTerminal.platform === "linux") {
            setEditor("inputPrefix", "if true; then");
            setEditor("inputText", 'printf "%s" "$HOME"');
            setEditor("inputSuffix", "fi");

            const hasKeyword = (id, word) => [...LineEditor.getContainer($(id))
                .querySelectorAll(".syntax-keyword")].some(token => token.textContent === word);

            await until(() => hasKeyword("inputPrefix", "then") &&
                hasKeyword("inputSuffix", "fi"),
                "Native Bash highlighting did not reach the input regions");
        }

        setEditor("inputPrefix", data.shellPrefix);
        setEditor("inputSuffix", data.shellSuffix);
        setEditor("beforeOutput", "SHELL OUTPUT PREFIX\r\n");
        setEditor("afterOutput", "\r\nSHELL OUTPUT SUFFIX");

        $("pasteButton").click();

        await until(() => value("inputText") === data.shellRaw,
            "Shell paste did not preserve source.");

        const expected = data.shellPrefix + "\n" + data.shellRaw + data.shellSuffix;

        equal(combined("inputText"), expected, "Combined Shell input");

        await until(() => ready("inputPrefix") && ready("inputText") && ready("inputSuffix"),
            "Shell highlighting did not reach every input region.");

        if (window.copyTerminal.platform === "win32") {
            assert(hasToken("inputPrefix", "variable"), "Missing prefix variable token.");
        }

        $("runButton").click();

        await until(() => $("status").textContent === "Finished · exit 0",
            "Simulated Shell execution did not finish.");

        assert($("outputText").value.includes("Simulated execution completed."),
            "Shell output was not displayed.");

        shellHistoryOutput = $("outputText").value;

        await until(() => ready("outputText"),
            "Shell output did not receive a syntax projection");

        const shellMirror = LineEditor.getContainer($("outputText"))
            .querySelector(".line-editor-highlight-content");

        assert(hasToken("outputText", "output-heading"),
            "Generated Shell run heading was not highlighted");

        assert(hasToken("outputText", "output-success"),
            "Generated Shell exit status was not highlighted");

        equal(shellMirror.textContent.replace(/\n$/, ""),
            shellHistoryOutput.replace(/\n$/, ""),
            "Shell highlighting changed the visible output text");
    });

    await check("malformed Agent boundary is reported without executing tools", async () => {
        $("agentMode").click();

        equal(value("inputPrefix"), "", "Shell prefix leaked into Agent mode");
        equal(value("inputSuffix"), "", "Shell suffix leaked into Agent mode");
        equal(value("beforeOutput"), "", "Shell output prefix leaked into Agent mode");
        equal(value("afterOutput"), "", "Shell output suffix leaked into Agent mode");

        assert(!$("shareInputFragments").checked, "Input sharing should default to independent");
        assert(!$("shareOutputFragments").checked, "Output sharing should default to independent");

        setEditor("inputPrefix", data.agentPrefix);

        $("pasteButton").click();

        await until(() => value("agentRawInput") === data.agentBody + "\n" + data.agentSuffix,
            "Agent paste did not preserve source.");

        // The previous Shell suffix must remain isolated.
        equal(value("inputSuffix"), "",
            "Independent Agent suffix unexpectedly contains Shell source.");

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
            data.agentPrefix + "\n" + data.agentBody + "\n" + data.agentSuffix + "invalid",
            "Validation modified the invalid source.");
    });

    await check("live invalidation blocks Run and Tools across all input regions", async () => {
        const marker = "@~~:invalid";
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        function verifyInvalidated(line) {
            assert($("inputPanel").classList.contains("agent-invalidated"),
                "Invalidated input panel did not receive its error outline");

            assert($("runButton").disabled, "Invalidated input enabled Run");
            assert($("toolsInputMode").disabled, "Invalidated input enabled Tools");

            equal($("inputInvalidation").textContent, `Invalidated batch · line ${line}`,
                "Invalidation indicator reported an incorrect line");

            const outline = getComputedStyle($("inputPanel"), "::after");

            const borderWidth = parseFloat(outline.borderTopWidth);
            const roundingTolerance = 1 / window.devicePixelRatio + 0.01;

            assert(borderWidth > 0 && Math.abs(borderWidth - 2) <= roundingTolerance,
                `Invalidation outline has unexpected width: ${outline.borderTopWidth}`);

            equal(outline.borderTopStyle, "solid", "Invalidation outline is not solid");
            equal(outline.borderTopColor, "rgb(239, 83, 80)", "Invalidation outline is not red");
            equal(outline.pointerEvents, "none", "Invalidation outline intercepts input");
        }

        function verifyNormal() {
            assert(!$("inputPanel").classList.contains("agent-invalidated"),
                "Normal input retained its invalidation outline");

            assert(!$("runButton").disabled, "Normal input disabled Run");
            equal($("inputInvalidation").textContent, "", "Stale invalidation indicator");

            if ($("agentMode").getAttribute("aria-pressed") === "true") {
                assert(!$("toolsInputMode").disabled, "Normal Agent input disabled Tools");
            }
        }

        function setParts(prefix, raw, suffix) {
            setEditor("inputPrefix", prefix);
            setEditor("agentRawInput", raw);
            setEditor("inputSuffix", suffix);
        }

        try {
            showRegion("inputPrefixBlock");
            showRegion("inputSuffixBlock");

            setParts(marker + "\n@agent-start", "~~:echo safe", "@agent-end");
            verifyInvalidated(1);

            setParts("@agent-start", "~~:echo safe\n" + marker, "@agent-end");
            verifyInvalidated(3);

            setParts("@agent-start", "~~:echo safe", "@agent-end\n" + marker);
            verifyInvalidated(4);

            const rejectedSource = combined("agentRawInput");

            $("runButton").click();
            $("toolsInputMode").click();

            // Explicit dispatch also exercises the handlers' guards rather
            // than relying exclusively on disabled native buttons.
            $("runButton").dispatchEvent(new MouseEvent("click", { bubbles: true }));
            $("toolsInputMode").dispatchEvent(new MouseEvent("click", { bubbles: true }));

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Invalidated input entered Tools view");

            equal(combined("agentRawInput"), rejectedSource,
                "Blocked actions changed invalidated source");

            await until(() => hasToken("inputSuffix", "agent-invalid"),
                "Invalidation marker did not receive error highlighting");

            const token = LineEditor.getContainer($("inputSuffix"))
                .querySelector(".syntax-agent-invalid");

            equal(token.textContent, marker, "Error highlighting changed the marker");

            equal(getComputedStyle(token).color, "rgb(255, 101, 101)",
                "Invalidation marker did not receive red syntax highlighting");

            setParts("@agent-start", "~~:echo inline " + marker, "@agent-end");
            verifyNormal();

            const ticks = String.fromCharCode(96).repeat(3);

            setParts("@agent-start", ["~~:pwsh", ticks, marker].join("\n"), "");
            verifyInvalidated(4);

            await until(() => hasToken("agentRawInput", "agent-invalid"),
                "Unfinished fenced payload did not highlight invalidation");

            setParts("@agent-start", "~~:echo safe", "@agent-end");

            const validWidth = $("inputPanel").getBoundingClientRect().width;
            const validHeight = $("inputPanel").getBoundingClientRect().height;

            setEditor("inputSuffix", "@agent-end\n" + marker);
            verifyInvalidated(4);

            equal($("inputPanel").getBoundingClientRect().width, validWidth,
                "Invalidation outline changed panel width");

            equal($("inputPanel").getBoundingClientRect().height, validHeight,
                "Invalidation outline changed panel height");

            // Invalidation must not depend on the syntax tokenization limit.
            setEditor("agentRawInput", "x".repeat(210000) + "\n" + marker);
            verifyInvalidated(3);

            setParts("@agent-start", "~~:echo safe", "@agent-end\n" + marker);

            $("shellMode").click();
            verifyNormal();

            const shellOriginal = value("inputText");

            try {
                setEditor("inputText", marker);
                verifyNormal();
            } finally {
                setEditor("inputText", shellOriginal);
                $("agentMode").click();
            }

            verifyInvalidated(4);

            setEditor("inputSuffix", "@agent-end");
            verifyNormal();
        } finally {
            if ($("agentMode").getAttribute("aria-pressed") !== "true") $("agentMode").click();

            setParts(original.prefix, original.raw, original.suffix);
        }
    });

    await check("rendered invalidation and asynchronous preparation preserve unsaved edits", async () => {
        const marker = "@~~:invalid";
        const ticks = String.fromCharCode(96).repeat(3);
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const body = [
            "~~:echo hello edited",
            "~~:write path=must-not-execute.txt",
            ticks,
            "original payload",
            ticks
        ].join("\n");

        function editPayload(editor, source) {
            LineEditor.setValue(editor, source);
            editor.dispatchEvent(new Event("input", { bubbles: true }));
        }

        async function enterTools() {
            $("toolsInputMode").click();

            await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
                "Valid source could not enter Tools");

            const module = [...$("agentInputArea").querySelectorAll(".agent-module")]
                .find(node => node.querySelector(".agent-module-header")
                    ?.textContent.startsWith("--- write"));

            assert(module, "Expected rendered write tool");

            module.querySelector(".agent-module-header").click();

            return module.querySelector("textarea");
        }

        async function enterRaw() {
            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Unable to return to Raw");
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", body);
            setEditor("inputSuffix", "@agent-end");

            let editor = await enterTools();

            editPayload(editor, "edited payload\n" + marker);

            assert($("inputPanel").classList.contains("agent-invalidated"),
                "Rendered payload invalidation was not detected");

            assert($("runButton").disabled, "Rendered invalidation did not disable Run");
            assert($("toolsInputMode").disabled, "Rendered invalidation did not disable Tools");

            equal($("toolsInputMode").getAttribute("aria-pressed"), "true",
                "Live invalidation unexpectedly discarded the current rendered view");

            editPayload(editor, "original payload");

            assert(!$("runButton").disabled, "Removing a rendered marker did not restore Run");

            // The test IPC handler deliberately delays parsing when the
            // source contains the echo invocation used above.
            $("runButton").click();

            editPayload(editor, "changed during preparation\n" + marker);

            await until(() => $("status").textContent === "Input changed during parsing; press Run again.",
                "Run preparation accepted stale rendered source");

            assert($("runButton").disabled,
                "Preparing a run cleared the live invalidation guard");

            equal(LineEditor.getValue(editor), "changed during preparation\n" + marker,
                "Run preparation discarded a newer rendered edit");

            await enterRaw();

            equal(value("agentRawInput"), body.replace("original payload",
                "changed during preparation\n" + marker),
                "Returning to Raw lost the invalidated rendered edit");

            assert($("inputPanel").classList.contains("agent-invalidated"),
                "Returning to Raw cleared the invalidation outline");

            $("toolsInputMode").click();

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Invalidated Raw source reentered Tools");

            setEditor("agentRawInput", body);

            assert(!$("runButton").disabled, "Corrected Raw source remained blocked");
            assert(!$("toolsInputMode").disabled, "Corrected Raw source could not enter Tools");

            editor = await enterTools();

            equal(LineEditor.getValue(editor), "original payload",
                "Corrected source did not reconstruct the expected tool");

            await enterRaw();
        } finally {
            if ($("toolsInputMode").getAttribute("aria-pressed") === "true") await enterRaw();

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Root tools preserve positional paths across Tools, Grid and Raw", async () => {
        $("rawInputMode").click();

        await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
            "Could not enter Raw before root tool verification");

        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const first = "C:\\DevProjects\\Original";
        const second = "D:\\Projects\\Another project\\";
        const editedFirst = "\\\\server\\share\\directory\\";
        const editedSecond = "E:\\New project\\";

        const body = [
            `  ~~:VERIFY-ROOT  "${first}"  `,
            `~~:switch-root "${second}"`,
            "~~:allowed-roots"
        ].join("\n");

        function findForm(type) {
            return $("agentInputArea").querySelector(
                `.agent-module[data-module-type="${type}"]`);
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", body);
            setEditor("inputSuffix", "@agent-end");

            $("toolsInputMode").click();

            await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
                "Root tools could not enter Tools view");

            const verify = findForm("verify-root");
            const change = findForm("switch-root");
            const list = findForm("allowed-roots");

            assert(verify && change && list, "A rendered root tool form is missing");
            assert(!list.querySelector("input, textarea, select"),
                "Allowed-roots unexpectedly exposes editable arguments");

            const verifyPath = verify.querySelector(".agent-tool-path");
            const switchPath = change.querySelector(".agent-tool-path");

            equal(verifyPath.value, first, "Verify-root path changed during rendering");
            equal(switchPath.value, second, "Switch-root trailing separator was lost");

            verify.querySelector(".agent-module-header").click();

            verifyPath.value = editedFirst;
            verifyPath.dispatchEvent(new InputEvent("input", { bubbles: true }));

            assert(verify.querySelector(".agent-module-header").textContent.includes(editedFirst),
                "Verify-root header did not update after editing");

            $("gridInputMode").click();

            await until(() => $("gridInputMode").getAttribute("aria-pressed") === "true",
                "Could not enter Grid with edited root tools");

            const verifyCell = $("agentInputArea").querySelector(
                '.agent-grid-block[data-module-type="verify-root"]');

            const switchCell = $("agentInputArea").querySelector(
                '.agent-grid-block[data-module-type="switch-root"]');

            const allowedCell = $("agentInputArea").querySelector(
                '.agent-grid-block[data-module-type="allowed-roots"]');

            assert(verifyCell && switchCell && allowedCell,
                "Grid did not include all three root tools");

            verifyCell.click();

            equal(findForm("verify-root").querySelector(".agent-tool-path").value,
                editedFirst, "Tools edit was lost on entering Grid");

            switchCell.click();

            const gridPath = findForm("switch-root").querySelector(".agent-tool-path");

            equal(gridPath.value, second, "Grid changed the original switch-root path");

            gridPath.value = editedSecond;
            gridPath.dispatchEvent(new InputEvent("input", { bubbles: true }));

            allowedCell.click();

            assert(!findForm("allowed-roots").querySelector("input, textarea, select"),
                "Grid introduced arguments for allowed-roots");

            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Could not serialize edited root tools back to Raw");

            const expected = body.replace(`"${first}"`, `"${editedFirst}"`)
                .replace(`"${second}"`, `"${editedSecond}"`);

            equal(value("agentRawInput"), expected,
                "Rendered root edits changed unrelated source or escaped literal backslashes");

            const parsed = await window.copyTerminal.parseAgentInput(combined("agentRawInput"));

            assert(parsed.ok, parsed.error);

            equal(parsed.modules.find(module => module.type === "verify-root").args.path,
                editedFirst, "Reparsed verification path is incorrect");

            equal(parsed.modules.find(module => module.type === "switch-root").args.path,
                editedSecond, "Reparsed destination path is incorrect");
        } finally {
            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Could not restore Raw view after root tool verification");

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Allowed roots Menu loads and manages independent authorization scopes", async () => {
        const panel = $("allowedRootsPanel");
        const permanent = $("permanentAllowedRoots");
        const temporary = $("temporaryAllowedRoots");
        const add = $("addPermanentAllowedRoot");
        const reload = $("reloadAllowedRoots");
        const status = $("allowedRootsStatus");
        const wasOpen = panel.open;

        function labels(container) {
            return [...container.querySelectorAll(".allowed-roots-path")]
                .map(element => element.textContent);
        }

        function successful() {
            return status.dataset.state === "success" && !reload.disabled;
        }

        try {
            panel.open = true;

            await until(() => successful() && labels(temporary).length === 1,
                "Allowed roots Menu did not load temporary authorization");

            equal(labels(permanent).length, 0,
                "Permanent fixture unexpectedly contained a grant");

            assert(labels(temporary)[0].endsWith("temporary-root-fixture"),
                "Incorrect temporary authorization displayed");

            assert(!add.disabled, "Permanent authorization action remained disabled");

            add.click();

            await until(() => successful() && labels(permanent).length === 1,
                "Permanent authorization did not appear after selection");

            assert(labels(permanent)[0].endsWith("permanent-root-fixture"),
                "Incorrect permanent authorization displayed");

            equal(labels(temporary).length, 1,
                "Adding permanent authorization changed temporary grants");

            temporary.querySelector(".allowed-roots-remove").click();

            await until(() => successful() && labels(temporary).length === 0,
                "Temporary revocation did not update the Menu");

            equal(labels(permanent).length, 1,
                "Temporary revocation removed permanent authorization");

            const persisted = await window.copyTerminal.loadAllowedRoots();

            assert(persisted.ok, persisted.error);
            equal(persisted.permanent.length, 1, "Permanent grant was not persisted");
            equal(persisted.temporary.length, 0, "Temporary grant survived revocation");

            permanent.querySelector(".allowed-roots-remove").click();

            await until(() => successful() && labels(permanent).length === 0,
                "Permanent revocation did not update the Menu");

            reload.click();

            await until(successful, "Permission reload failed");

            equal(labels(permanent).length, 0, "Removed permanent grant reappeared");
            equal(labels(temporary).length, 0, "Removed temporary grant reappeared");
        } finally {
            panel.open = wasOpen;
        }
    });

    await check("Help selector exposes all registry topics and preserves invalid selections", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        async function enterTools() {
            $("toolsInputMode").click();

            await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
                "Help invocation could not enter Tools");

            const module = [...$("agentInputArea").querySelectorAll(".agent-module")]
                .find(node => node.querySelector(".agent-module-header")
                    ?.textContent.startsWith("--- help"));

            assert(module, "Rendered Help module is missing");

            const header = module.querySelector(".agent-module-header");

            header.click();

            const selector = module.querySelector("select");

            assert(selector, "Help documentation selector is missing");

            return { selector, header };
        }

        async function enterRaw() {
            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Help invocation could not return to Raw");
        }

        function selectedText(selector) {
            return selector.options[selector.selectedIndex].textContent;
        }

        function selectTopic(selector, label) {
            const option = [...selector.options].find(item => item.textContent === label);

            assert(option, `Missing documentation option: ${label}`);

            selector.value = option.value;
            selector.dispatchEvent(new Event("change", { bubbles: true }));
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("inputSuffix", "@agent-end");
            setEditor("agentRawInput", '~~:help tool="read"');

            assert(window.AgentToolRegistry, "Shared tool registry is missing");

            let form = await enterTools();

            const labels = [...form.selector.options].map(option => option.textContent);

            equal(JSON.stringify(labels), JSON.stringify([
                "List available tools",
                ...AgentToolRegistry.toolNames,
                ...AgentToolRegistry.topicNames.map(name => `${name} (documentation topic)`)
            ]), "Help selector disagrees with the authoritative registry");

            equal(selectedText(form.selector), "read", "Wrong initially selected documentation");

            selectTopic(form.selector, "section (documentation topic)");

            equal(form.header.textContent, "--- help - section ---",
                "Help header did not update");

            await enterRaw();

            equal(value("agentRawInput"), "~~:help tool=section",
                "Edited Help selection did not serialize correctly");

            setEditor("agentRawInput", '~~:help tool="../file-utils.js"');

            form = await enterTools();

            equal(selectedText(form.selector), 'Unknown: "../file-utils.js"',
                "Invalid documentation name was silently normalized");

            await enterRaw();

            equal(value("agentRawInput"), '~~:help tool="../file-utils.js"',
                "Unchanged invalid documentation selection lost original source");

            form = await enterTools();

            selectTopic(form.selector, "List available tools");

            equal(form.header.textContent, "--- help - List tools ---",
                "List mode header did not update");

            await enterRaw();

            equal(value("agentRawInput"), "~~:help", "List mode did not remove tool argument");
            equal(value("inputPrefix"), "@agent-start", "Help edit changed prefix");
            equal(value("inputSuffix"), "@agent-end", "Help edit changed suffix");
        } finally {
            if ($("toolsInputMode").getAttribute("aria-pressed") === "true") {
                $("rawInputMode").click();
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Exec uses compact native editing and preserves the original invocation", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const header = " \t\\~~:EXEC\t  ";
        const linux = window.copyTerminal.platform === "linux";
        const command = linux
            ? 'if true; then printf "%s" "$HOME"; fi  '
            : '$value = "a=b"; Write-Output $value  ';
        const updated = linux
            ? 'if true; then printf "%s" updated; fi'
            : '$value = "updated"; Write-Output $value';
        const tokenType = linux ? "keyword" : "variable";

        function edit(editor, source) {
            LineEditor.setValue(editor, source);
            editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", header + command);
            setEditor("inputSuffix", "@agent-end");

            await until(() => linux
                ? [...LineEditor.getContainer($("agentRawInput")).querySelectorAll(".syntax-keyword")]
                    .some(token => token.textContent === "then")
                : hasToken("agentRawInput", tokenType),
                "Raw Exec command did not receive native highlighting");

            $("toolsInputMode").click();

            await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
                "Valid Exec command did not enter Tools");

            const module = [...$("agentInputArea").querySelectorAll(".agent-module")]
                .find(node => node.querySelector(".agent-module-header")
                    ?.textContent.startsWith("--- exec"));

            assert(module, "Rendered Exec module is missing");

            const moduleHeader = module.querySelector(".agent-module-header");

            moduleHeader.click();

            const editor = module.querySelector("textarea");

            assert(editor, "Rendered Exec editor is missing");

            equal(LineEditor.getValue(editor), command, "Rendered Exec changed command whitespace");
            equal(editor.getAttribute("aria-invalid"), "false", "Valid command marked invalid");

            const container = LineEditor.getContainer(editor);

            await until(() => [...container.querySelectorAll(".syntax-" + tokenType)]
                .some(token => !linux || token.textContent === "then"),
                "Rendered Exec command did not receive native highlighting");

            equal(editor.placeholder, linux ? "Single-line Bash command..."
                : "Single-line PowerShell command...", "Incorrect native Exec placeholder");

            const height = container.getBoundingClientRect().height;

            assert(height >= 30 && height <= 80,
                `Exec editor is not compact: ${height}px`);

            edit(editor, "Write-Output first\nWrite-Output second");

            equal(editor.getAttribute("aria-invalid"), "true",
                "Multiline Exec edit was not marked invalid");
            assert(editor.title.includes(linux ? "Use bash" : "Use pwsh"),
                "Multiline Exec guidance references the wrong script tool");

            const beforeRejectedExecHistoryCount = document.querySelectorAll("[data-history-load]").length;

            $("status").textContent = "Awaiting multiline Exec rejection";
            $("runButton").click();

            await until(() => $("status").textContent === "Unable to prepare run · See output",
                "Multiline Exec edit did not receive a concise rejection status");

            equal($("status").dataset.state, "error", "Rejected Exec did not report an error state");

            assert($("outputText").value.includes("exec must stay on one line"),
                "Detailed multiline Exec rejection was missing from output");

            assert($("outputText").value.includes("Use pwsh for multiline scripts on Windows or bash on Linux."),
                "Output diagnostic omitted the cross-platform script tool guidance");

            equal(document.querySelectorAll("[data-history-load]").length, beforeRejectedExecHistoryCount,
                "Invalid Exec preparation created or removed execution History");

            assert($("stopButton").disabled, "Invalid Exec preparation started an execution");

            equal($("toolsInputMode").getAttribute("aria-pressed"), "true",
                "Rejected edit unexpectedly discarded Tools view");

            equal(LineEditor.getValue(editor), "Write-Output first\nWrite-Output second",
                "Rejected multiline edit was lost or silently flattened");

            edit(editor, "");

            equal(editor.getAttribute("aria-invalid"), "true",
                "Empty Exec command was not marked invalid");

            edit(editor, updated);

            equal(editor.getAttribute("aria-invalid"), "false",
                "Corrected command remained invalid");

            assert(moduleHeader.textContent.includes(updated),
                "Exec header did not update with edited command");

            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Corrected Exec command could not return to Raw");

            equal(value("agentRawInput"), header + updated,
                "Rendered Exec edit changed invocation formatting");

            equal(value("inputPrefix"), "@agent-start", "Exec edit changed prefix");
            equal(value("inputSuffix"), "@agent-end", "Exec edit changed suffix");
        } finally {
            // Restore only after returning to Raw. A failed assertion in
            // Tools must remain visible, not trigger a cleanup confirmation.
            if ($("rawInputMode").getAttribute("aria-pressed") === "true") {
                setEditor("inputPrefix", original.prefix);
                setEditor("agentRawInput", original.raw);
                setEditor("inputSuffix", original.suffix);
            }
        }
    });

    await check("Ripgrep editor preserves source and argument edits across Raw, Tools and Grid", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const source = '~~:rg path="." pattern="original"\n~~:echo unchanged';

        async function enterView(id) {
            $(id).click();

            await until(() => $(id).getAttribute("aria-pressed") === "true",
                "Unable to enter " + id);
        }

        function getForm() {
            const form = $("agentInputArea").querySelector('.agent-module[data-module-type="rg"]');

            assert(form, "Rendered ripgrep form missing");

            return form;
        }

        function field(form, name) {
            const control = form.querySelector('input[name="' + name + '"]');

            assert(control, "Missing ripgrep field: " + name);

            return control;
        }

        function edit(control, text) {
            control.value = text;
            control.dispatchEvent(new Event("input", { bubbles: true }));
            control.dispatchEvent(new Event("change", { bubbles: true }));
        }

        function editCheckbox(control, checked) {
            control.checked = checked;
            control.dispatchEvent(new Event("input", { bubbles: true }));
            control.dispatchEvent(new Event("change", { bubbles: true }));
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", source);
            setEditor("inputSuffix", "@agent-end");

            await until(() => hasToken("agentRawInput", "agent-tool"),
                "Ripgrep invocation did not receive Agent highlighting");

            await enterView("toolsInputMode");

            let form = getForm();
            let header = form.querySelector(".agent-module-header");

            assert(header.textContent.includes("original"),
                "Ripgrep header does not identify its search");

            header.click();

            equal(field(form, "path").value, ".", "Incorrect initial search path");
            equal(field(form, "pattern").value, "original", "Incorrect initial pattern");
            equal(field(form, "context").value, "0", "Incorrect context default");
            equal(field(form, "globs").value, "[]", "Incorrect glob default");

            assert(field(form, "caseSensitive").checked, "Case-sensitive default lost");
            assert(!field(form, "fixedStrings").checked, "Unexpected fixed-string default");
            assert(!field(form, "hidden").checked, "Unexpected hidden-file default");
            assert(!field(form, "noIgnore").checked, "Unexpected no-ignore default");

            await enterView("rawInputMode");

            equal(value("agentRawInput"), source,
                "Unedited ripgrep form changed the original source");

            await enterView("toolsInputMode");

            form = getForm();
            header = form.querySelector(".agent-module-header");

            if (form.querySelector(".agent-module-content").hidden) header.click();

            edit(field(form, "pattern"), "class Mesh|struct Mesh");
            edit(field(form, "context"), "6");
            editCheckbox(field(form, "caseSensitive"), false);

            assert(header.textContent.includes("class Mesh|struct Mesh"),
                "Ripgrep header did not update after editing");

            await enterView("gridInputMode");

            const block = $("agentInputArea")
                .querySelector('.agent-grid-block[data-module-type="rg"]');

            assert(block, "Ripgrep Grid block missing");

            block.click();

            form = getForm();

            equal(field(form, "pattern").value, "class Mesh|struct Mesh",
                "Tools pattern edit was lost when entering Grid");

            equal(field(form, "context").value, "6",
                "Tools context edit was lost when entering Grid");

            assert(!field(form, "caseSensitive").checked,
                "Tools case-sensitivity edit was lost when entering Grid");

            edit(field(form, "path"), "src folder");
            edit(field(form, "globs"), '["*.h","*.cpp"]');

            await enterView("rawInputMode");

            const raw = value("agentRawInput");
            const parsed = await window.copyTerminal.parseAgentInput(
                combined("agentRawInput")
            );

            assert(parsed.ok, parsed.error || "Edited ripgrep invocation failed parsing");

            const rg = parsed.modules.find(module => module.type === "rg");

            assert(rg, "Edited ripgrep invocation is missing");

            equal(rg.args.path, "src folder", "Edited path lost during serialization");
            equal(rg.args.pattern, "class Mesh|struct Mesh", "Edited pattern lost");
            equal(rg.args.context, "6", "Edited context lost");
            equal(rg.args.globs, '["*.h","*.cpp"]', "Edited globs lost");
            equal(String(rg.args.caseSensitive), "false", "Edited case sensitivity lost");

            for (const name of ["fixedStrings", "hidden", "noIgnore"]) {
                assert(!Object.hasOwn(rg.args, name),
                    "Untouched optional argument was inserted: " + name);
            }

            assert(raw.endsWith("\n~~:echo unchanged"),
                "Ripgrep edit changed the neighboring invocation");

            equal(value("inputPrefix"), "@agent-start", "Ripgrep edit changed prefix");
            equal(value("inputSuffix"), "@agent-end", "Ripgrep edit changed suffix");

            const paste = $("pasteButton");
            const copy = $("copyButton");
            const copyFile = $("copyFileButton");
            const controls = [paste, copy, copyFile];
            const disabled = controls.map(control => control.disabled);

            try {
                for (const control of controls) control.disabled = false;

                const color = control => getComputedStyle(control).backgroundColor;

                equal(color(paste), "rgb(36, 89, 166)", "Paste is not blue");
                equal(color(copy), color(paste), "Copy does not match Paste");

                assert(color(copyFile) !== color(paste),
                    "Copy file incorrectly inherited the blue clipboard style");
            } finally {
                controls.forEach((control, index) => {
                    control.disabled = disabled[index];
                });
            }
        } finally {
            if ($("rawInputMode").getAttribute("aria-pressed") !== "true") {
                await enterView("rawInputMode");
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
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

    await check("Agent Run preserves preparation snapshots and restores complete Shell and Agent history", async () => {
        const editedBody = data.agentBody.replace("~~:echo hello", "~~:echo hello edited");
        const originalOutput = {
            prefix: value("beforeOutput"),
            suffix: value("afterOutput")
        };

        const capturedPrefix = "CAPTURED AGENT OUTPUT PREFIX\r\n";
        const capturedSuffix = "\r\nCAPTURED AGENT OUTPUT SUFFIX";
        const laterPrefix = "LATER AGENT OUTPUT PREFIX\r\n";
        const laterSuffix = "\r\nLATER AGENT OUTPUT SUFFIX";

        function loadHistory(mode) {
            const label = mode === "Shell" && window.copyTerminal.platform === "linux" ? "Bash" : mode;
            const entry = [...document.querySelectorAll(".history-entry")]
                .find(element => element.querySelector(".history-toggle")
                    ?.textContent.startsWith(`${label} · `));

            assert(entry, `${mode} history entry missing`);
            entry.querySelector("[data-history-load]").click();
        }

        function expectInput(mode, prefix, raw, suffix) {
            const rawId = mode === "Shell" ? "inputText" : "agentRawInput";
            const modeId = mode === "Shell" ? "shellMode" : "agentMode";

            equal($(modeId).getAttribute("aria-pressed"), "true",
                `${mode} history did not select its mode`);

            equal(value("inputPrefix"), prefix, `${mode} history prefix`);
            equal(value(rawId), raw, `${mode} history raw input`);
            equal(value("inputSuffix"), suffix, `${mode} history suffix`);
        }

        try {
            setEditor("beforeOutput", capturedPrefix);
            setEditor("afterOutput", capturedSuffix);

            $("rawOutputMode").click();

            equal($("rawOutputMode").getAttribute("aria-pressed"), "true",
                "Unable to select Raw output before execution");

            $("runButton").click();

            assert($("runButton").disabled, "Run preparation did not begin");

            // The Agent parser is still awaiting its delayed IPC response.
            // These edits belong to the next run, not the prepared run.
            setEditor("beforeOutput", laterPrefix);
            setEditor("afterOutput", laterSuffix);

            await until(() => $("status").textContent === "Finished · exit 0",
                "Simulated Agent execution did not finish.");

            equal(combined("agentRawInput"),
                data.agentPrefix + "\n" + editedBody + "\n" + data.agentSuffix,
                "Agent execution preparation changed source.");

            equal(value("beforeOutput"), laterPrefix,
                "Run preparation overwrote a newer output prefix");

            equal(value("afterOutput"), laterSuffix,
                "Run preparation overwrote a newer output suffix");

            const agentRawOutput = $("outputText").value;

            assert(agentRawOutput.startsWith("CAPTURED AGENT OUTPUT PREFIX"),
                "Run used an output prefix edited during parsing");

            assert(agentRawOutput.endsWith("CAPTURED AGENT OUTPUT SUFFIX"),
                "Run used an output suffix edited during parsing");

            assert(agentRawOutput.includes("Simulated execution completed."),
                "Agent output was not displayed");

            assert(!agentRawOutput.includes("Processed-only detail."),
                "Raw output incorrectly contains a processed-only frame");

            assert(!agentRawOutput.includes("LATER AGENT OUTPUT"),
                "Prepared output included a later fragment");

            $("processedOutputMode").click();

            const agentProcessedOutput = $("outputText").value;

            assert(agentProcessedOutput.includes("Processed-only detail."),
                "Processed output did not retain its independent stream");

            assert(agentProcessedOutput !== agentRawOutput,
                "Raw and Processed output unexpectedly match");

            // Overwrite the live editor contents before restoring history.
            setEditor("inputPrefix", "Modified input prefix");
            setEditor("agentRawInput", "Modified Agent body");
            setEditor("inputSuffix", "Modified input suffix");

            loadHistory("Shell");

            expectInput("Shell", data.shellPrefix, data.shellRaw, data.shellSuffix);

            equal(value("beforeOutput"), "SHELL OUTPUT PREFIX\r\n",
                "Shell history output prefix");

            equal(value("afterOutput"), "\r\nSHELL OUTPUT SUFFIX",
                "Shell history output suffix");

            equal($("outputText").value, shellHistoryOutput,
                "Shell history did not restore its exact output");

            equal($("processedOutputMode").getAttribute("aria-pressed"), "true",
                "Shell history did not restore its saved output view");

            // Modify the restored Shell workspace as well.
            setEditor("inputPrefix", "Modified Shell prefix");
            setEditor("inputText", "Modified Shell body");
            setEditor("inputSuffix", "Modified Shell suffix");
            setEditor("beforeOutput", "Modified Shell output prefix");
            setEditor("afterOutput", "Modified Shell output suffix");

            loadHistory("Agent");

            expectInput("Agent", data.agentPrefix, editedBody, data.agentSuffix);

            equal(value("beforeOutput"), capturedPrefix,
                "Agent history did not restore the captured output prefix");

            equal(value("afterOutput"), capturedSuffix,
                "Agent history did not restore the captured output suffix");

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Agent history did not restore Raw input view");

            equal($("rawOutputMode").getAttribute("aria-pressed"), "true",
                "Agent history did not restore the output view used during execution");

            equal($("outputText").value, agentRawOutput,
                "Agent history did not restore its exact Raw output");

            $("processedOutputMode").click();

            equal($("outputText").value, agentProcessedOutput,
                "Agent history did not restore its exact Processed output");

            // Restore Shell once more to verify that the history entries
            // remain immutable after loading and editing their contents.
            loadHistory("Shell");
            expectInput("Shell", data.shellPrefix, data.shellRaw, data.shellSuffix);

            equal($("outputText").value, shellHistoryOutput,
                "Editing a restored run mutated its history entry");

            loadHistory("Agent");
            expectInput("Agent", data.agentPrefix, editedBody, data.agentSuffix);

            equal($("outputText").value, agentRawOutput,
                "Repeated Agent history restoration changed its output");
        } finally {
            // Leave the workspace in the state expected by the remaining tests.
            $("agentMode").click();
            setEditor("inputPrefix", data.agentPrefix);
            setEditor("agentRawInput", editedBody);
            setEditor("inputSuffix", data.agentSuffix);
            setEditor("beforeOutput", originalOutput.prefix);
            setEditor("afterOutput", originalOutput.suffix);
            $("processedOutputMode").click();
        }
    });

    await check("connected editor layout retains independent regions and relocated ignore panel", async () => {
        const inputDocument = $("inputDocument");
        const outputDocument = $("outputDocument");
        const ignorePanel = $("globalIgnorePanel");

        const regionIds = [
            "inputPrefixBlock", "inputSuffixBlock",
            "beforeOutputBlock", "afterOutputBlock"
        ];

        const originalFolded = regionIds.map(id => $(id).dataset.collapsed === "true");
        const originalIgnoreOpen = ignorePanel.open;
        const originalOutputPrefix = value("beforeOutput");

        function gutter(id) {
            return LineEditor.getContainer($(id)).querySelector(".line-editor-gutter");
        }

        function near(actual, expected, message) {
            assert(Math.abs(actual - expected) < 1.5, `${message}: ${actual} versus ${expected}`);
        }

        function verifyAligned(document, ids) {
            const rect = document.getBoundingClientRect();
            const first = gutter(ids[0]).getBoundingClientRect();

            assert(first.width > 0, "Expected visible editor gutter");
            near(first.left, rect.left + document.clientLeft, "Gutter begins at document edge");

            for (const id of ids) {
                const current = gutter(id).getBoundingClientRect();

                near(current.left, first.left, `${id} gutter position`);
                near(current.width, first.width, `${id} gutter width`);
            }

            const width = parseFloat(getComputedStyle(document)
                .getPropertyValue("--workspace-gutter-width"));

            near(width, first.width, "Document gutter background width");
        }

        try {
            for (const id of regionIds) showRegion(id);

            ignorePanel.open = false;

            assert(inputDocument.contains($("inputPrefixBlock")), "Prefix is outside input document");
            assert(inputDocument.contains($("inputCenterBlock")), "Raw input is outside input document");
            assert(inputDocument.contains($("inputSuffixBlock")), "Suffix is outside input document");

            equal(ignorePanel.previousElementSibling, inputDocument,
                "Global ignore rules should follow the entire input document");

            assert(!ignorePanel.hidden, "Ignore rules should be visible in Agent mode");

            verifyAligned(inputDocument, ["inputPrefix", "agentRawInput", "inputSuffix"]);
            verifyAligned(outputDocument, ["beforeOutput", "outputText", "afterOutput"]);

            const previousHeight = inputDocument.getBoundingClientRect().height;

            ignorePanel.open = true;

            await until(() => inputDocument.getBoundingClientRect().height < previousHeight,
                "Opening the ignore panel should shrink the connected document.");

            const inputRect = inputDocument.getBoundingClientRect();
            const ignoreRect = ignorePanel.getBoundingClientRect();
            const suffixRect = $("inputSuffixBlock").getBoundingClientRect();

            assert(inputRect.bottom <= ignoreRect.top + 1,
                "Ignore panel overlaps the input document");

            assert(suffixRect.bottom <= inputRect.bottom + 1,
                "Suffix overflows the connected input document");

            ignorePanel.open = false;

            setEditor("beforeOutput", Array(101).fill("output prefix").join("\n"));

            verifyAligned(outputDocument, ["beforeOutput", "outputText", "afterOutput"]);

            const expandedWidth = gutter("beforeOutput").getBoundingClientRect().width;

            assert(expandedWidth >= 45, "Output gutter did not accommodate three-digit lines");

            setEditor("beforeOutput", originalOutputPrefix);

            const originalPrefix = value("inputPrefix");
            const originalSuffix = value("inputSuffix");

            $("inputPrefixBlock").querySelector(".stack-block-title").click();

            equal($("inputPrefixBlock").dataset.collapsed, "true", "Prefix did not fold");
            equal(value("inputPrefix"), originalPrefix, "Folding modified prefix source");
            equal(value("inputSuffix"), originalSuffix, "Folding modified suffix source");

            showRegion("inputPrefixBlock");

            const beforeResize = $("inputPrefixBlock").getBoundingClientRect().height;

            $("inputPrefixSplitter").dispatchEvent(new KeyboardEvent("keydown", {
                key: "ArrowUp", bubbles: true, shiftKey: true
            }));

            const afterResize = $("inputPrefixBlock").getBoundingClientRect().height;

            assert(afterResize <= beforeResize + 1, "Keyboard resizing increased prefix height");
            equal(value("inputPrefix"), originalPrefix, "Resizing modified prefix source");

            $("toolsInputMode").click();

            await until(() => inputDocument.classList.contains("rendered-document"),
                "Tools view did not switch to the rendered layout.");

            assert($("inputPrefixBlock").hidden, "Rendered layout should hide the prefix region");
            assert($("inputSuffixBlock").hidden, "Rendered layout should hide the suffix region");

            $("rawInputMode").click();

            await until(() => !inputDocument.classList.contains("rendered-document"),
                "Raw view did not restore the connected layout.");

            verifyAligned(inputDocument, ["inputPrefix", "agentRawInput", "inputSuffix"]);
        } finally {
            setEditor("beforeOutput", originalOutputPrefix);
            ignorePanel.open = originalIgnoreOpen;

            for (let i = 0; i < regionIds.length; i++) {
                const block = $(regionIds[i]);

                if ((block.dataset.collapsed === "true") !== originalFolded[i]) {
                    block.querySelector(".stack-block-title").click();
                }
            }
        }
    });

    await check("input regions share immediate logical numbering and gutter widths", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        function gutter(id) {
            return LineEditor.getContainer($(id)).querySelector(".line-editor-gutter");
        }

        function numbers(id) {
            return gutter(id).querySelector(".line-editor-numbers")
                .textContent.split("\n").map(label => label === "-" ? "-" : Number(label));
        }

        function equalNumbers(id, expected) {
            equal(JSON.stringify(numbers(id)), JSON.stringify(expected),
                `Incorrect logical line numbers in ${id}`);
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "~~:echo first\n~~:echo second");
            setEditor("inputSuffix", "@agent-end");

            equalNumbers("inputPrefix", [1]);
            equalNumbers("agentRawInput", [2, 3]);
            equalNumbers("inputSuffix", [4]);

            const initialWidth = gutter("inputPrefix").style.width;

            equal(gutter("agentRawInput").style.width, initialWidth, "Initial Raw gutter width");
            equal(gutter("inputSuffix").style.width, initialWidth, "Initial suffix gutter width");

            // Existing explicit line endings share the same logical boundary.
            setEditor("inputPrefix", "@agent-start\r\n");

            equalNumbers("inputPrefix", [1, "-"]);
            equalNumbers("agentRawInput", [2, 3]);
            equalNumbers("inputSuffix", [4]);

            // Inserting lines into the prefix must synchronously renumber
            // later regions without waiting for syntax tokenization.
            const expandedPrefix = Array(100).fill("description")
                .concat("@agent-start").join("\n");

            setEditor("inputPrefix", expandedPrefix);

            equalNumbers("agentRawInput", [102, 103]);
            equalNumbers("inputSuffix", [104]);

            const expandedWidth = gutter("inputPrefix").style.width;

            assert(parseFloat(expandedWidth) > parseFloat(initialWidth),
                "Shared gutter did not expand for three-digit line numbers.");

            equal(gutter("agentRawInput").style.width, expandedWidth, "Expanded Raw gutter width");
            equal(gutter("inputSuffix").style.width, expandedWidth, "Expanded suffix gutter width");

            setEditor("inputPrefix", "@agent-start");

            equalNumbers("agentRawInput", [2, 3]);
            equalNumbers("inputSuffix", [4]);
            equal(gutter("inputSuffix").style.width, initialWidth, "Gutter did not shrink");

            setEditor("agentRawInput", "");

            equalNumbers("agentRawInput", ["-"]);
            equalNumbers("inputSuffix", [2]);

            setEditor("inputPrefix", "first\nsecond\n\n");
            setEditor("agentRawInput", "third\nfourth\n");
            setEditor("inputSuffix", "fifth");

            equalNumbers("inputPrefix", [1, 2, 3, "-"]);
            equalNumbers("agentRawInput", [4, 5, "-"]);
            equalNumbers("inputSuffix", [6]);

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");

            equalNumbers("inputPrefix", ["-"]);
            equalNumbers("agentRawInput", [1, 2, 3]);
            equalNumbers("inputSuffix", ["-"]);

            equal(value("inputPrefix"), "", "Numbering modified empty prefix");
            equal(value("agentRawInput"), "third\nfourth\n", "Numbering modified raw source");
            equal(value("inputSuffix"), "", "Numbering modified empty suffix");

            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "");
            setEditor("inputSuffix", "@agent-end");

            equal(value("inputPrefix"), "@agent-start", "Numbering changed prefix text");
            equal(value("inputSuffix"), "@agent-end", "Numbering changed suffix text");

            // Mode changes must recalculate numbering from the active source.
            $("shellMode").click();

            equalNumbers("inputPrefix", [1]);
            equalNumbers("inputText", [2, "-"]);
            equalNumbers("inputSuffix", [3]);

            $("agentMode").click();

            equalNumbers("inputPrefix", [1]);
            equalNumbers("inputSuffix", [2]);
        } finally {
            if ($("agentMode").getAttribute("aria-pressed") !== "true") {
                $("agentMode").click();
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Agent codeblock focus dims only the appropriate document regions", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const ticks = String.fromCharCode(96).repeat(3);
        const raw = [
            "~~:pwsh", ticks, "$value = 42", ticks,
            "~~:write path=example.json", ticks,
            '{"enabled": true}', ticks
        ].join("\n");

        const editor = $("agentRawInput");

        function tokenElement(id, name, expectedText) {
            return [...LineEditor.getContainer($(id))
                .querySelectorAll(`.syntax-${name}`)]
                .find(node => node.textContent.includes(expectedText));
        }

        function dimmed(node) {
            return !!node?.closest(".syntax-agent-focus-dim");
        }

        function focusAt(offset) {
            editor.focus();
            editor.setSelectionRange(offset, offset);
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", raw);
            setEditor("inputSuffix", "@agent-end");

            showRegion("inputPrefixBlock");
            showRegion("inputSuffixBlock");

            focusAt(0);

            await until(() => {
                const variable = tokenElement("agentRawInput", "variable", "$value");
                const header = tokenElement("agentRawInput", "agent-tool", "pwsh");

                return variable && header && dimmed(variable) && !dimmed(header);
            }, "Unfocused Agent payload was not dimmed.");

            const dimming = $("focusDimming");
            const grayscale = $("focusGrayscale");
            const variable = tokenElement("agentRawInput", "variable", "$value");
            const dimmedRegion = variable.closest(".syntax-agent-focus-dim");

            function setSlider(slider, value) {
                slider.value = String(value);
                slider.dispatchEvent(new Event("input", { bubbles: true }));
            }

            equal(dimming.valueAsNumber, 22, "Incorrect default dimming");
            equal(grayscale.valueAsNumber, 0, "Incorrect default grayscale");
            equal(getComputedStyle(dimmedRegion).opacity, "0.78", "Default opacity changed");

            try {
                setSlider(dimming, 0);

                equal(getComputedStyle(dimmedRegion).opacity, "1",
                    "Zero dimming should restore full brightness");

                setSlider(dimming, 80);

                equal(getComputedStyle(dimmedRegion).opacity, "0.2",
                    "Maximum dimming should leave 20 percent opacity");

                setSlider(grayscale, 100);

                equal(getComputedStyle(dimmedRegion).filter, "grayscale(1)",
                    "Maximum grayscale should remove all saturation");

                equal(getComputedStyle(dimmedRegion).opacity, "0.2",
                    "Grayscale changed the independent brightness setting");

                setSlider(grayscale, 50);

                equal(getComputedStyle(dimmedRegion).filter, "grayscale(0.5)",
                    "Partial grayscale did not update live");

                equal($("focusDimmingValue").value, "80%", "Dimming display did not update");
                equal($("focusGrayscaleValue").value, "50%", "Grayscale display did not update");

                equal(tokenElement("agentRawInput", "variable", "$value"), variable,
                    "Appearance sliders rebuilt existing highlighting tokens");

                assert(!dimmed(tokenElement("agentRawInput", "agent-tool", "pwsh")),
                    "Appearance sliders dimmed the focused Agent header");

                equal(value("agentRawInput"), raw, "Appearance sliders modified source");
            } finally {
                $("focusAppearanceReset").click();
            }

            equal(dimming.valueAsNumber, 22, "Reset did not restore default dimming");
            equal(grayscale.valueAsNumber, 0, "Reset did not restore default grayscale");
            equal(getComputedStyle(dimmedRegion).opacity, "0.78", "Reset did not restore opacity");
            equal(getComputedStyle(dimmedRegion).filter, "grayscale(0)", "Reset did not restore color");

            focusAt(raw.indexOf("$value") + 1);

            await until(() => {
                const variable = tokenElement("agentRawInput", "variable", "$value");
                const header = tokenElement("agentRawInput", "agent-tool", "pwsh");

                return variable && header && !dimmed(variable) && dimmed(header);
            }, "Focused PowerShell block did not restore normal colors.");

            assert(dimmed(tokenElement("inputPrefix", "agent-boundary", "@agent-start")),
                "Prefix did not dim with focused payload.");

            assert(dimmed(tokenElement("inputSuffix", "agent-boundary", "@agent-end")),
                "Suffix did not dim with focused payload.");

            focusAt(raw.indexOf('"enabled"') + 2);

            await until(() => {
                const variable = tokenElement("agentRawInput", "variable", "$value");
                const property = tokenElement("agentRawInput", "property", '"enabled"');

                return variable && property && dimmed(variable) && !dimmed(property);
            }, "Moving focus between codeblocks did not update highlighting.");

            focusAt(0);

            await until(() => {
                const boundary = tokenElement("inputPrefix", "agent-boundary", "@agent-start");

                return boundary && !dimmed(boundary);
            }, "Leaving a codeblock did not restore Agent header colors.");

            equal(value("agentRawInput"), raw, "Focus highlighting modified input");

            // A block can span all three workspace input regions.
            setEditor("inputPrefix", ["@agent-start", "~~:pwsh", ticks].join("\n"));
            setEditor("agentRawInput", "$value = 42");
            setEditor("inputSuffix", [ticks, "@agent-end"].join("\n"));

            focusAt(2);

            await until(() => {
                const variable = tokenElement("agentRawInput", "variable", "$value");
                const opening = tokenElement("inputPrefix", "agent-fence", ticks);
                const closing = tokenElement("inputSuffix", "agent-fence", ticks);
                const boundary = tokenElement("inputPrefix", "agent-boundary", "@agent-start");

                return variable && opening && closing && boundary &&
                    !dimmed(variable) && !dimmed(opening) &&
                    !dimmed(closing) && dimmed(boundary);
            }, "Cross-region codeblock focus was not synchronized.");

            equal(value("agentRawInput"), "$value = 42", "Cross-region focus modified source");

            const focusedVariable = tokenElement("agentRawInput", "variable", "$value");

            assert(focusedVariable && !dimmed(focusedVariable),
                "Expected active payload before transferring focus");

            const savedStart = editor.selectionStart;
            const savedEnd = editor.selectionEnd;

            // The Menu starts as a collapsed rail. Expand it using the
            // actual splitter controls before testing keyboard focus.
            if ($("menuPanel").dataset.collapsed === "true") {
                for (let i = 0; i < 5; i++) {
                    $("menuSplitter").dispatchEvent(new KeyboardEvent("keydown", {
                        key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true
                    }));
                }
            }

            equal($("menuPanel").dataset.collapsed, "false",
                "Menu did not expand for focus retention testing");

            $("focusDimming").focus();
            await sleep(150);

            equal(document.activeElement, $("focusDimming"),
                "Menu slider did not receive actual keyboard focus");

            equal(tokenElement("agentRawInput", "variable", "$value"), focusedVariable,
                "Moving focus to the Menu rebuilt the highlight projection");

            assert(!dimmed(focusedVariable),
                "Active payload lost its highlight when the Menu received focus");

            setSlider($("focusDimming"), 45);
            await sleep(150);

            assert(!dimmed(focusedVariable),
                "Changing a Menu preference reset the active payload");

            equal(editor.selectionStart, savedStart, "Menu interaction moved the selection start");
            equal(editor.selectionEnd, savedEnd, "Menu interaction moved the selection end");

            $("focusAppearanceReset").click();

            const prefixEditor = $("inputPrefix");
            prefixEditor.focus();
            prefixEditor.setSelectionRange(0, 0);
            document.dispatchEvent(new Event("selectionchange"));

            await until(() => {
                const variable = tokenElement("agentRawInput", "variable", "$value");
                const boundary = tokenElement("inputPrefix", "agent-boundary", "@agent-start");

                return variable && boundary && dimmed(variable) && !dimmed(boundary);
            }, "Moving the caret outside a payload did not restore normal header highlighting");

            $("focusGrayscale").focus();
            await sleep(150);

            assert(dimmed(tokenElement("agentRawInput", "variable", "$value")),
                "Menu focus unexpectedly activated a codeblock");
        } finally {
            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
            editor.blur();
        }
    });

    await check("replacement differences preserve syntax and update in Raw and Tools views", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const ticks = String.fromCharCode(96).repeat(3);

        const raw = [
            '~~:replace path="example.js"',
            ticks,
            "const unchanged = true;",
            "const limit = 100;",
            ticks,
            ticks,
            "const unchanged = true;",
            "const limit = 250;",
            ticks
        ].join("\n");

        function changed(container, type) {
            return [...container.querySelectorAll(`.syntax-replace-${type}`)]
                .map(node => node.textContent).join("");
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", raw);
            setEditor("inputSuffix", "@agent-end");

            const rawContainer = LineEditor.getContainer($("agentRawInput"));

            await until(() =>
                changed(rawContainer, "removed") === "100" &&
                changed(rawContainer, "added") === "250",
                "Raw replacement differences were not highlighted.");

            const editor = $("agentRawInput");

            function focusReplacement(offset) {
                editor.focus();
                editor.setSelectionRange(offset, offset);
                document.dispatchEvent(new Event("selectionchange"));
            }

            function pairFocused() {
                const before = rawContainer.querySelector(".syntax-replace-removed");
                const after = rawContainer.querySelector(".syntax-replace-added");
                const header = rawContainer.querySelector(".syntax-agent-tool");

                return before && after && header &&
                    !before.closest(".syntax-agent-focus-dim") &&
                    !after.closest(".syntax-agent-focus-dim") &&
                    !!header.closest(".syntax-agent-focus-dim");
            }

            focusReplacement(raw.indexOf("100"));

            await until(pairFocused, "Focusing the old payload did not activate both replacement payloads");

            const focusedBefore = rawContainer.querySelector(".syntax-replace-removed");
            const focusedAfter = rawContainer.querySelector(".syntax-replace-added");

            focusReplacement(raw.indexOf("250"));
            await sleep(150);

            assert(pairFocused(), "Focusing the new payload did not preserve the replacement focus group");

            equal(rawContainer.querySelector(".syntax-replace-removed"), focusedBefore,
                "Moving within the replacement pair rebuilt the old payload");

            equal(rawContainer.querySelector(".syntax-replace-added"), focusedAfter,
                "Moving within the replacement pair rebuilt the new payload");

            $("replaceSameSyntax").focus();
            await sleep(150);

            equal(document.activeElement, $("replaceSameSyntax"),
                "Replacement slider did not receive keyboard focus");

            assert(pairFocused(), "Moving focus to the Menu dimmed a replacement payload");

            const removed = rawContainer.querySelector(".syntax-replace-removed");
            const added = rawContainer.querySelector(".syntax-replace-added");

            assert(getComputedStyle(removed).backgroundColor !== "rgba(0, 0, 0, 0)",
                "Removed text has no visible background.");

            assert(getComputedStyle(added).backgroundColor !== "rgba(0, 0, 0, 0)",
                "Added text has no visible background.");

            equal(value("agentRawInput"), raw, "Raw comparison changed source");

            function chooseAppearance(name, value) {
                const radio = document.querySelector(`input[name="${name}"][value="${value}"]`);
                assert(radio, `Missing appearance control: ${name} ${value}`);
                radio.click();
            }

            const oldNumber = removed.querySelector(".syntax-number");
            const newNumber = added.querySelector(".syntax-number");
            const unchangedKeyword = rawContainer.querySelector(".syntax-replace-payload .syntax-keyword");

            assert(oldNumber && newNumber && unchangedKeyword,
                "Replacement appearance requires preserved syntax tokens");

            equal(getComputedStyle(oldNumber).color, "rgb(216, 222, 233)",
                "Default changed text must be white");

            equal(getComputedStyle(unchangedKeyword).color, "rgb(201, 160, 239)",
                "Default unchanged text must retain syntax coloring");

            function setRange(id, value, commit = true) {
                const slider = $(id);
                slider.value = String(value);
                slider.dispatchEvent(new Event("input", { bubbles: true }));

                if (commit) slider.dispatchEvent(new Event("change", { bubbles: true }));
            }

            // Normalize CSS color() and rgb() representations into comparable
            // RGBA bytes without depending on Chromium's serialization format.
            function colorBytes(color) {
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 1;

                const context = canvas.getContext("2d");
                context.fillStyle = color;
                context.fillRect(0, 0, 1, 1);

                return Array.from(context.getImageData(0, 0, 1, 1).data);
            }

            function assertColor(color, expected, message) {
                const actual = colorBytes(color);

                assert(actual.every((channel, i) => Math.abs(channel - expected[i]) <= 1),
                    `${message}: expected ${expected}, got ${actual}`);
            }

            setRange("replaceSameSyntax", 0);
            chooseAppearance("replaceDiffHighlight", "none");
            chooseAppearance("replaceDiffSyntax", "diff");

            equal(getComputedStyle(unchangedKeyword).color, "rgb(216, 222, 233)",
                "White base syntax did not update");

            equal(getComputedStyle(removed).backgroundColor, "rgba(0, 0, 0, 0)",
                "Disabled replacement background remained visible");

            equal(getComputedStyle(oldNumber).color, "rgb(239, 160, 160)",
                "Removed text did not use the diff font color");

            equal(getComputedStyle(newNumber).color, "rgb(142, 214, 164)",
                "Added text did not use the diff font color");

            setRange("replaceSameSyntax", 50);

            assertColor(getComputedStyle(unchangedKeyword).color, [209, 191, 236, 255],
                "Intermediate syntax color did not interpolate toward white");

            equal($("replaceSameSyntaxValue").value, "50% color",
                "Same syntax slider value label did not update");

            setRange("replaceSameSyntax", 100);

            assertColor(getComputedStyle(unchangedKeyword).color, [201, 160, 239, 255],
                "Center anchor did not restore the original syntax palette");

            setRange("replaceSameSyntax", 160);

            assert(Math.abs(colorBytes(getComputedStyle(unchangedKeyword).color)[3] - 102) <= 1,
                "60 percent dimming did not leave 40 percent text opacity");

            equal($("replaceSameSyntaxValue").value, "60% dimmed",
                "Dimming value label did not update");

            setRange("replaceSameSyntax", 200);

            equal(colorBytes(getComputedStyle(unchangedKeyword).color)[3], 0,
                "Maximum unchanged syntax dimming did not make the text transparent");

            equal(getComputedStyle(oldNumber).color, "rgb(239, 160, 160)",
                "Unchanged syntax dimming affected removed text");

            equal(getComputedStyle(newNumber).color, "rgb(142, 214, 164)",
                "Unchanged syntax dimming affected added text");

            chooseAppearance("replaceDiffSyntax", "syntax");

            equal(getComputedStyle(oldNumber).color, "rgb(227, 173, 131)",
                "Diff syntax must remain independent of unchanged text dimming");

            chooseAppearance("replaceDiffHighlight", "underline");

            equal(getComputedStyle(removed).textDecorationLine, "underline",
                "Removed text did not receive an underline");

            equal(getComputedStyle(added).textDecorationLine, "underline",
                "Added text did not receive an underline");

            equal(getComputedStyle(removed).textDecorationThickness, "3px",
                "Diff underline did not use the requested thickness");

            equal(getComputedStyle(removed).backgroundColor, "rgba(0, 0, 0, 0)",
                "Underline mode retained a diff background");

            equal(getComputedStyle(unchangedKeyword).textDecorationLine, "none",
                "Underline mode decorated unchanged syntax");

            chooseAppearance("replaceDiffSyntax", "diff");
            setRange("replaceDiffContrast", 0);

            const lowInk = colorBytes(getComputedStyle(oldNumber).color);
            const lowUnderline = colorBytes(getComputedStyle(removed).textDecorationColor);

            setRange("replaceDiffContrast", 50);

            const normalInk = colorBytes(getComputedStyle(oldNumber).color);
            const normalUnderline = colorBytes(getComputedStyle(removed).textDecorationColor);

            setRange("replaceDiffContrast", 100);

            const highInk = colorBytes(getComputedStyle(oldNumber).color);
            const highUnderline = colorBytes(getComputedStyle(removed).textDecorationColor);

            assert(lowInk[0] < normalInk[0],
                "Low contrast did not dim the normal foreground");

            assert(highInk[0] === normalInk[0] &&
                highInk[1] < normalInk[1] && highInk[2] < normalInk[2],
                "High contrast must increase red saturation rather than brightness");

            assertColor(getComputedStyle(oldNumber).color, [239, 65, 65, 255],
                "High contrast did not restore the strong red endpoint");

            assertColor(getComputedStyle(newNumber).color, [45, 214, 85, 255],
                "High contrast did not restore the strong green endpoint");

            setRange("replaceDiffContrast", 75);

            assertColor(getComputedStyle(oldNumber).color, [239, 113, 113, 255],
                "Intermediate high contrast did not interpolate red saturation");

            assertColor(getComputedStyle(newNumber).color, [94, 214, 125, 255],
                "Intermediate high contrast did not interpolate green saturation");

            assert(lowUnderline[3] < normalUnderline[3] && normalUnderline[3] < highUnderline[3],
                "Underline contrast did not increase continuously");

            chooseAppearance("replaceDiffHighlight", "diff");
            setRange("replaceDiffContrast", 0);

            equal(getComputedStyle(removed).backgroundColor, "rgba(202, 65, 65, 0.12)",
                "Low contrast did not reduce the replacement background");

            setRange("replaceDiffContrast", 50);

            equal(getComputedStyle(removed).backgroundColor, "rgba(202, 65, 65, 0.32)",
                "Normal contrast did not restore the original replacement background");

            setRange("replaceDiffContrast", 100);

            equal(getComputedStyle(removed).backgroundColor, "rgba(202, 65, 65, 0.6)",
                "High contrast did not strengthen the replacement background");

            equal(getComputedStyle(removed).textDecorationLine, "none",
                "Background mode retained an underline");

            chooseAppearance("replaceDiffSyntax", "white");

            equal(getComputedStyle(oldNumber).color, "rgb(216, 222, 233)",
                "Diff contrast incorrectly changed white foreground");

            chooseAppearance("replaceDiffSyntax", "syntax");

            equal(getComputedStyle(oldNumber).color, "rgb(227, 173, 131)",
                "Diff contrast incorrectly changed ordinary syntax colors");

            equal(rawContainer.querySelector(".syntax-replace-removed"), removed,
                "Appearance change rebuilt replacement tokens");

            // Exercise the modifier tracking used by native range inputs.
            document.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Control", ctrlKey: true, bubbles: true
            }));

            try {
                setRange("replaceSameSyntax", 149);

                equal($("replaceSameSyntax").valueAsNumber, 100,
                    "Ctrl did not snap Same syntax to the center anchor");

                setRange("replaceSameSyntax", 151);

                equal($("replaceSameSyntax").valueAsNumber, 200,
                    "Ctrl did not snap Same syntax to the right anchor");

                setRange("replaceDiffContrast", 19);

                equal($("replaceDiffContrast").valueAsNumber, 0,
                    "Ctrl did not snap Diff contrast to the left anchor");

                setRange("replaceDiffContrast", 71);

                equal($("replaceDiffContrast").valueAsNumber, 50,
                    "Ctrl did not snap Diff contrast to the center anchor");

                $("replaceDiffContrast").dispatchEvent(new KeyboardEvent("keydown", {
                    key: "ArrowRight", ctrlKey: true, bubbles: true, cancelable: true
                }));

                equal($("replaceDiffContrast").valueAsNumber, 100,
                    "Ctrl+Right did not advance to the next contrast anchor");

                $("replaceDiffContrast").dispatchEvent(new KeyboardEvent("keydown", {
                    key: "ArrowLeft", ctrlKey: true, bubbles: true, cancelable: true
                }));

                equal($("replaceDiffContrast").valueAsNumber, 50,
                    "Ctrl+Left did not return to the previous contrast anchor");
            } finally {
                document.dispatchEvent(new KeyboardEvent("keyup", {
                    key: "Control", ctrlKey: false, bubbles: true
                }));
            }

            setRange("replaceSameSyntax", 137);
            setRange("replaceDiffContrast", 63);

            equal($("replaceSameSyntax").valueAsNumber, 137,
                "Same syntax remained snapped after Ctrl release");

            equal($("replaceDiffContrast").valueAsNumber, 63,
                "Diff contrast remained snapped after Ctrl release");

            $("replaceAppearanceReset").click();

            await until(() => $("menuSettingsStatus").dataset.state === "success",
                "Replacement appearance settings were not saved.");

            $("toolsInputMode").click();

            await until(() => !$("agentRenderedArea").hidden,
                "Replacement Tools view did not open.");

            const module = [...$("agentInputArea").querySelectorAll(".agent-module")]
                .find(element => element.querySelector(".agent-module-header")
                    ?.textContent.includes("replace"));

            assert(module, "Expected rendered replacement module");

            const content = module.querySelector(".agent-module-content");

            if (content.hidden) module.querySelector(".agent-module-header").click();

            const [oldArea, newArea] = module.querySelectorAll("textarea");
            const oldContainer = LineEditor.getContainer(oldArea);
            const newContainer = LineEditor.getContainer(newArea);

            await until(() =>
                changed(oldContainer, "removed") === "100" &&
                changed(newContainer, "added") === "250",
                "Rendered replacement differences were not highlighted.");

            chooseAppearance("replaceDiffHighlight", "underline");
            chooseAppearance("replaceDiffSyntax", "diff");

            const renderedRemoved = oldContainer.querySelector(".syntax-replace-removed");
            const renderedAdded = newContainer.querySelector(".syntax-replace-added");
            const renderedKeyword = oldContainer.querySelector(".syntax-replace-payload .syntax-keyword");

            assert(renderedKeyword, "Tools replacement lost unchanged syntax tokens");

            equal(getComputedStyle(renderedRemoved).backgroundColor, "rgba(0, 0, 0, 0)",
                "Tools underline mode retained a background");

            equal(getComputedStyle(renderedRemoved).textDecorationLine, "underline",
                "Tools view ignored the removed underline");

            equal(getComputedStyle(renderedAdded).textDecorationThickness, "3px",
                "Tools view ignored the added underline thickness");

            equal(getComputedStyle(renderedRemoved.querySelector(".syntax-number")).color,
                "rgb(239, 160, 160)", "Tools view ignored removed diff syntax");

            equal(getComputedStyle(renderedAdded.querySelector(".syntax-number")).color,
                "rgb(142, 214, 164)", "Tools view ignored added diff syntax");

            setRange("replaceSameSyntax", 160);

            assert(Math.abs(colorBytes(getComputedStyle(renderedKeyword).color)[3] - 102) <= 1,
                "Tools view ignored unchanged syntax dimming");

            setRange("replaceDiffContrast", 100);
            chooseAppearance("replaceDiffHighlight", "diff");

            equal(getComputedStyle(renderedRemoved).backgroundColor, "rgba(202, 65, 65, 0.6)",
                "Tools view ignored high contrast");

            chooseAppearance("replaceDiffHighlight", "none");

            equal(getComputedStyle(renderedRemoved).backgroundColor, "rgba(0, 0, 0, 0)",
                "Tools view ignored the disabled diff highlight");

            equal(getComputedStyle(renderedRemoved).textDecorationLine, "none",
                "Tools view retained an obsolete underline");

            $("replaceAppearanceReset").click();

            const originalNew = newArea.value;

            newArea.value = "const unchanged = true;\nconst limit = 100;";
            newArea.dispatchEvent(new Event("input", { bubbles: true }));

            await until(() =>
                changed(oldContainer, "removed") === "" &&
                changed(newContainer, "added") === "",
                "Identical rendered payloads retained obsolete diff colors.");

            newArea.value = originalNew;
            newArea.dispatchEvent(new Event("input", { bubbles: true }));

            await until(() =>
                changed(oldContainer, "removed") === "100" &&
                changed(newContainer, "added") === "250",
                "Rendered comparison did not update after editing.");

            $("rawInputMode").click();

            await until(() => !$("agentRawInputArea").hidden,
                "Raw view did not return after replacement editing.");

            equal(value("agentRawInput"), raw,
                "Replacement comparison changed serialized Agent source.");
        } finally {
            if (!$("agentRenderedArea").hidden) {
                $("rawInputMode").click();
                await until(() => !$("agentRawInputArea").hidden,
                    "Could not restore Raw view after replacement test.");
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("whitespace decoration preserves source and updates in Raw and Tools views", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const ticks = String.fromCharCode(96).repeat(3);

        const source = [
            '~~:replace path="whitespace.js"',
            ticks,
            "    oldAction();",
            "",
            "    oldCleanup();",
            ticks,
            ticks,
            "    initializeWorkspace();",
            "    restoreHistory();",
            "    verifyFragments();",
            ticks,
            '~~:replace path="indentation.js"',
            ticks,
            "    const value = 42;",
            ticks,
            ticks,
            "        const value = 42;",
            ticks
        ].join("\n");

        function selected(name) {
            return document.querySelector(`input[name="${name}"]:checked`).value;
        }

        const previous = {
            replaceDiffWhitespace: selected("replaceDiffWhitespace"),
            replaceDiffHighlight: selected("replaceDiffHighlight")
        };

        function choose(name, value) {
            document.querySelector(`input[name="${name}"][value="${value}"]`).click();
        }

        function verifyAppearance(container) {
            const indent = container.querySelector(".syntax-replace-indent.syntax-replace-removed");
            const addedIndent = container.querySelector(".syntax-replace-indent.syntax-replace-added");
            const blank = container.querySelector(".syntax-replace-line-break.syntax-replace-removed");

            assert(indent && addedIndent && blank,
                "Expected distinct incidental indentation and blank-line decorations");

            equal(indent.textContent, "    ", "Incidental indentation changed its source");

            const originalWidth = indent.getBoundingClientRect().width;

            assert(originalWidth > 0, "Incidental indentation has no rendered width");

            for (const highlight of ["diff", "underline", "none"]) {
                choose("replaceDiffHighlight", highlight);

                for (const whitespace of ["full", "dotted", "hidden"]) {
                    choose("replaceDiffWhitespace", whitespace);

                    for (const node of [indent, addedIndent]) {
                        const style = getComputedStyle(node);
                        const context = `${highlight}/${whitespace}`;

                        equal(style.backgroundColor, "rgba(0, 0, 0, 0)",
                            `Unexpected incidental indentation background: ${context}`);

                        equal(style.textDecorationLine, whitespace === "hidden" ? "none" : "underline",
                            `Incorrect independent whitespace decoration: ${context}`);

                        if (whitespace !== "hidden") {
                            equal(style.textDecorationStyle, whitespace === "dotted" ? "dotted" : "solid",
                                `Incorrect whitespace underline style: ${context}`);

                            equal(style.textDecorationThickness, whitespace === "dotted" ? "2px" : "3px",
                                `Incorrect whitespace underline thickness: ${context}`);
                        }
                    }

                    const marker = getComputedStyle(blank, "::before");

                    if (highlight === "none" && whitespace === "hidden") {
                        equal(marker.content, "none",
                            "Blank-line marker remained visible with both decorations disabled");
                    } else {
                        equal(marker.borderBottomStyle, "dotted",
                            `Missing blank-line marker: ${highlight}/${whitespace}`);
                    }
                }
            }

            equal(container.querySelector(".syntax-replace-indent.syntax-replace-removed"), indent,
                "Changing whitespace preferences rebuilt the highlight layer");

            equal(indent.getBoundingClientRect().width, originalWidth,
                "Changing whitespace preferences altered text geometry");
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", source);
            setEditor("inputSuffix", "@agent-end");

            const rawEditor = $("agentRawInput");
            const rawContainer = LineEditor.getContainer(rawEditor);

            await until(() =>
                rawContainer.querySelector(".syntax-replace-indent.syntax-replace-removed") &&
                rawContainer.querySelector(".syntax-replace-line-break.syntax-replace-removed"),
                "Raw whitespace decorations did not render");

            verifyAppearance(rawContainer);

            choose("replaceDiffHighlight", "underline");
            choose("replaceDiffWhitespace", "hidden");

            const actualIndent = [...rawContainer.querySelectorAll(".syntax-replace-removed")]
                .find(node => node.textContent === "    " &&
                    !node.classList.contains("syntax-replace-indent"));

            assert(actualIndent, "Actual indentation edit was classified as incidental");

            equal(getComputedStyle(actualIndent).textDecorationLine, "underline",
                "Hidden mode concealed a genuine indentation edit");

            equal(rawContainer.querySelector(".line-editor-highlight-content").textContent,
                rawEditor.value, "Whitespace decoration changed the Raw mirror text");

            equal(value("agentRawInput"), source, "Whitespace appearance changed stored source");

            $("toolsInputMode").click();

            await until(() => $("toolsInputMode").getAttribute("aria-pressed") === "true",
                "Unable to open Tools for whitespace verification");

            const module = [...$("agentInputArea").querySelectorAll(".agent-module")]
                .find(node => node.querySelector(".agent-module-header")
                    ?.textContent.startsWith("--- replace"));

            assert(module, "Rendered replacement tool missing");

            module.querySelector(".agent-module-header").click();

            await until(() =>
                module.querySelector(".syntax-replace-indent.syntax-replace-removed") &&
                module.querySelector(".syntax-replace-indent.syntax-replace-added") &&
                module.querySelector(".syntax-replace-line-break.syntax-replace-removed"),
                "Tools whitespace decorations did not render");

            verifyAppearance(module);

            for (const editor of module.querySelectorAll("textarea")) {
                const mirror = LineEditor.getContainer(editor)
                    ?.querySelector(".line-editor-highlight-content");

                if (mirror) equal(mirror.textContent, editor.value,
                    "Whitespace decoration changed a rendered editor's mirror");
            }

            $("rawInputMode").click();

            await until(() => $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Unable to return to Raw after whitespace verification");

            equal(value("agentRawInput"), source,
                "Whitespace rendering changed source during Tools round trip");

            choose("replaceDiffWhitespace", "hidden");
            $("replaceAppearanceReset").click();

            equal(selected("replaceDiffWhitespace"), "dotted",
                "Restore defaults did not reset the whitespace preference");
        } finally {
            $("rawInputMode").click();

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);

            for (const [name, value] of Object.entries(previous)) choose(name, value);

            await until(() => $("menuSettingsStatus").dataset.state === "success",
                "Unable to restore appearance preferences");
        }
    });

    await check("Grid wraps, supports selection and resizing, and preserves nested payload edits", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix")
        };

        const fence = String.fromCharCode(96).repeat(4);
        const nestedFence = String.fromCharCode(96).repeat(3);

        const payload = [
            "# Example",
            nestedFence + "javascript",
            "const example = 42;",
            nestedFence
        ].join("\r\n");

        const source = [
            '~~:section title="Grid verification"',
            "~~:echo first",
            "~~:write path=grid-example.md",
            fence,
            payload,
            fence,
            "~~:echo second",
            "~~:echo third",
            "~~:echo fourth",
            "~~:echo fifth",
            "~~:echo sixth"
        ].join("\r\n");

        async function enter(view) {
            $(view + "InputMode").click();

            await until(() => $(view + "InputMode").getAttribute("aria-pressed") === "true",
                `Unable to enter ${view} view`);
        }

        function block(type) {
            return $("agentInputArea").querySelector(
                `.agent-grid-block[data-module-type="${type}"]`
            );
        }

        function selectedForm() {
            return $("agentInputArea").querySelector(".agent-grid-editor-body .agent-module");
        }

        function columns() {
            const sequence = $("agentInputArea").querySelector(".agent-grid-sequence");
            return Number(sequence.style.getPropertyValue("--agent-grid-columns"));
        }

        function resizeInput(key) {
            $("mainSplitter").dispatchEvent(new KeyboardEvent("keydown", {
                key, shiftKey: true, bubbles: true
            }));
        }

        let resizeSteps = 0;
        let widenSteps = 0;

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", source);
            setEditor("inputSuffix", "@agent-end");

            const exact = combined("agentRawInput");
            const parsed = await window.copyTerminal.parseAgentInput(exact);

            assert(parsed.ok, "Grid fixture could not be parsed");

            await enter("grid");

            const blocks = [...$("agentInputArea").querySelectorAll(".agent-grid-block")];

            equal(blocks.length, parsed.modules.length, "Grid omitted parsed modules");

            equal(
                JSON.stringify(blocks.map(item => item.dataset.moduleType)),
                JSON.stringify(parsed.modules.map(item => item.type)),
                "Grid changed module order"
            );

            equal($("agentInputArea").querySelectorAll(".agent-module").length, 1,
                "Grid attached multiple module forms");

            assert($("inputPrefixBlock").hidden, "Grid did not hide the separate prefix");
            assert($("inputSuffixBlock").hidden, "Grid did not hide the separate suffix");

            const viewport = $("agentInputArea").querySelector(".agent-grid-viewport");
            const editorBody = $("agentInputArea").querySelector(".agent-grid-editor-body");
            const divider = $("agentInputArea").querySelector(".agent-grid-divider");

            assert(viewport.getBoundingClientRect().height > 0, "Grid viewport is not visible");
            assert(editorBody.getBoundingClientRect().height > 0, "Shared editor is not visible");

            const initialHeight = viewport.getBoundingClientRect().height;
            const initialShare = Number(divider.getAttribute("aria-valuenow"));

            divider.dispatchEvent(new KeyboardEvent("keydown", {
                key: "ArrowDown", bubbles: true
            }));

            await until(() => viewport.getBoundingClientRect().height > initialHeight,
                "Grid divider did not resize the viewport");

            divider.dispatchEvent(new KeyboardEvent("keydown", {
                key: "ArrowUp", bubbles: true
            }));

            equal(Number(divider.getAttribute("aria-valuenow")), initialShare,
                "Grid divider did not return to its original position");

            // Earlier workspace tests expand the Menu panel, so the
            // input panel may initially be too narrow for multiple columns.
            while (viewport.clientWidth < 414 && widenSteps < 6
                && $("outputPanel").getBoundingClientRect().width >= 100) {
                resizeInput("ArrowRight");
                widenSteps++;
                await sleep(50);
            }

            // ResizeObserver notifications occur asynchronously after layout.
            // Verify the measured geometry rather than a stale column count.
            const expectedColumns = () => AgentGridUI.columnCount(viewport.clientWidth);

            const geometry = () => JSON.stringify({
                inputPanel: $("inputPanel").getBoundingClientRect().width,
                inputArea: $("agentInputArea").getBoundingClientRect().width,
                viewport: viewport.clientWidth,
                columns: columns(),
                expectedColumns: expectedColumns()
            });

            await until(() => columns() === expectedColumns(),
                `Grid column calculation did not settle: ${geometry()}`);

            const wideColumns = columns();

            assert(viewport.clientWidth >= 274,
                `Browser fixture is too narrow for two columns: ${geometry()}`);

            assert(wideColumns >= 2,
                `Grid did not use the available width: ${geometry()}`);

            while (columns() >= wideColumns && resizeSteps < 4) {
                resizeInput("ArrowLeft");
                resizeSteps++;
                await sleep(50);
            }

            await until(() => columns() === expectedColumns(),
                `Narrow Grid column calculation did not settle: ${geometry()}`);

            assert(columns() < wideColumns,
                `Grid did not wrap when the panel narrowed: ${geometry()}`);

            const narrowBlocks = [...$("agentInputArea").querySelectorAll(".agent-grid-block")];

            equal(narrowBlocks[0].getBoundingClientRect().width, 114,
                "Grid blocks shrank instead of wrapping");

            while (resizeSteps > 0) {
                resizeInput("ArrowRight");
                resizeSteps--;
            }

            await until(() => columns() === wideColumns && columns() === expectedColumns(),
                `Grid did not restore its column count: ${geometry()}`);

            block("write").click();

            const form = selectedForm();
            const payloadEditor = form.querySelector("textarea");

            equal(LineEditor.getValue(payloadEditor), payload, "Nested fenced payload changed");

            equal(getComputedStyle(block("section").querySelector(".agent-grid-type")).color,
                "rgb(201, 160, 239)", "Grid directive color differs from Raw palette");

            const updated = payload.replace("42", "73");

            LineEditor.setValue(payloadEditor, updated);
            payloadEditor.dispatchEvent(new InputEvent("input", { bubbles: true }));
            payloadEditor.setSelectionRange(4, 9);

            block("echo").click();
            block("write").click();

            equal(selectedForm(), form, "Selecting another module destroyed the previous form");
            equal(LineEditor.getValue(payloadEditor), updated, "Grid selection lost edits");
            equal(payloadEditor.selectionStart, 4, "Grid selection lost the textarea selection start");
            equal(payloadEditor.selectionEnd, 9, "Grid selection lost the textarea selection end");

            const first = blocks[0];
            const selectedIndex = Number(block("write").dataset.moduleIndex);

            first.focus();

            first.dispatchEvent(new KeyboardEvent("keydown", {
                key: "End", bubbles: true
            }));

            equal(AgentUI.getSelection(), blocks.length - 1, "Grid End navigation failed");

            block("write").click();

            await enter("tools");

            equal($("agentInputArea").querySelectorAll(".agent-module").length, blocks.length,
                "Tools failed to attach all module forms");

            assert($("agentInputArea").contains(form), "Tools recreated the selected Grid form");

            await enter("grid");

            equal(AgentUI.getSelection(), selectedIndex, "View switch lost Grid selection");
            equal(selectedForm(), form, "Returning to Grid recreated the form");

            await enter("raw");

            equal(combined("agentRawInput"), exact.replace("const example = 42;", "const example = 73;"),
                "Grid changed source outside the edited payload");

            equal(value("inputPrefix"), "@agent-start", "Grid changed prefix");
            equal(value("inputSuffix"), "@agent-end", "Grid changed suffix");

            await enter("grid");

            equal(selectedForm(), form, "Compatible Raw reparse recreated the form");

            await enter("raw");
        } finally {
            while (resizeSteps > 0) {
                resizeInput("ArrowRight");
                resizeSteps--;
            }

            while (widenSteps > 0) {
                resizeInput("ArrowLeft");
                widenSteps--;
            }

            if ($("rawInputMode").getAttribute("aria-pressed") !== "true") {
                await enter("raw");
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Raw, Tools and Grid execute identical source and restore historical presentation", async () => {
        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix"),
            before: value("beforeOutput"),
            after: value("afterOutput")
        };

        const source = data.agentBody.replace("~~:echo hello", "~~:echo grid execution");

        async function enter(view) {
            $(view + "InputMode").click();

            await until(() => $(view + "InputMode").getAttribute("aria-pressed") === "true",
                `Unable to enter ${view} view`);
        }

        async function run(expectDuplicate = false) {
            $("runButton").click();

            assert($("runButton").disabled,
                "Execution preparation did not start");

            const dialog = $("duplicateExecutionDialog");

            if (expectDuplicate) {
                await until(() => dialog.open,
                    "Intentional duplicate execution did not request confirmation");

                assert($("runButton").disabled,
                    "Run became available during duplicate confirmation");

                $("duplicateExecutionConfirm").click();
            }

            await until(() => dialog.open || (!$("runButton").disabled
                && $("status").textContent === "Finished · exit 0"),
                "Execution from the selected input view failed");

            assert(!dialog.open, "Unexpected duplicate execution dialog");
        }

        try {
            setEditor("inputPrefix", data.agentPrefix);
            setEditor("agentRawInput", source);
            setEditor("inputSuffix", data.agentSuffix);

            const exact = combined("agentRawInput");

            await run();
            await enter("tools");

            const forms = [...$("agentInputArea").querySelectorAll(".agent-module")];
            const section = forms.find(form => form.dataset.moduleType === "section");
            const echo = forms.find(form => form.dataset.moduleType === "echo");

            assert(section && echo, "Expected section and echo forms");

            for (const form of [section, echo]) {
                const content = form.querySelector(".agent-module-content");

                if (content.hidden) form.querySelector(".agent-module-header").click();

                assert(!content.hidden, "Tool form did not expand");
            }

            const editor = echo.querySelector("textarea");

            editor.setSelectionRange(2, 6);
            editor.focus();

            const previousOutput = $("outputText").value;
            const previousHistory = [...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad).join(",");

            $("runButton").click();

            await until(() => $("duplicateExecutionDialog").open,
                "Duplicate Tools input did not request confirmation");

            equal(document.activeElement, $("duplicateExecutionCancel"),
                "Cancel did not receive default focus");

            equal(document.querySelectorAll('.history-entry[data-duplicate-match="true"]').length,
                1, "Previous matching execution was not highlighted");

            assert($("historyShell").dataset.collapsed !== "true",
                "Duplicate warning did not reveal History");

            equal($("outputText").value, previousOutput,
                "Duplicate preparation cleared the previous output");

            // Even explicitly dispatched Run events must be rejected
            // while the first attempt awaits its confirmation.
            for (let index = 0; index < 3; index++) {
                $("runButton").dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }

            $("duplicateExecutionCancel").click();

            await until(() => !$("runButton").disabled && !$("duplicateExecutionDialog").open,
                "Duplicate cancellation did not release execution preparation");

            equal($("status").textContent, "Duplicate execution cancelled",
                "Cancellation did not report its outcome");

            equal($("outputText").value, previousOutput,
                "Cancellation changed the previous output");

            equal([...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad).join(","),
                previousHistory, "Cancellation created or removed a history entry");

            equal(document.querySelectorAll('.history-entry[data-duplicate-match="true"]').length,
                0, "Cancellation left transient history highlights");

            equal(document.activeElement, editor,
                "Cancellation did not restore the previously focused editor");

            equal(editor.selectionStart, 2, "Cancellation changed editor selection start");
            equal(editor.selectionEnd, 6, "Cancellation changed editor selection end");

            assert($("agentInputArea").contains(echo),
                "Cancellation recreated the existing editor");

            await run(true);

            assert($("agentInputArea").contains(section), "Run recreated the expanded section");
            assert($("agentInputArea").contains(echo), "Run recreated the expanded echo");

            assert(!section.querySelector(".agent-module-content").hidden, "Run collapsed the section");
            assert(!echo.querySelector(".agent-module-content").hidden, "Run collapsed the echo");

            equal(editor.selectionStart, 2, "Run lost editor selection start");
            equal(editor.selectionEnd, 6, "Run lost editor selection end");

            await enter("grid");

            const echoBlock = $("agentInputArea").querySelector(
                '.agent-grid-block[data-module-type="echo"]'
            );

            echoBlock.click();

            const selected = AgentUI.getSelection();

            equal($("agentInputArea").querySelector(".agent-grid-editor-body .agent-module"), echo,
                "Grid did not reuse the existing Tools editor");

            const previousHistoryIds = new Set(
                [...document.querySelectorAll("[data-history-load]")]
                    .map(button => button.dataset.historyLoad)
            );

            await run(true);

            equal(AgentUI.getSelection(), selected, "Grid Run lost module selection");

            equal($("agentInputArea").querySelector(".agent-grid-editor-body .agent-module"), echo,
                "Grid Run recreated the selected form");

            const historyButtons = [...document.querySelectorAll("[data-history-load]")];

            const newEntries = historyButtons.filter(button =>
                !previousHistoryIds.has(button.dataset.historyLoad));

            equal(newEntries.length, 1, "Grid execution must create exactly one new history entry");

            const historyId = newEntries[0].dataset.historyLoad;

            assert(historyId, "Grid history entry has no identity");

            await enter("raw");

            const changedRaw = value("agentRawInput")
                .replace("grid execution", "unsynchronized source");

            setEditor("agentRawInput", changedRaw);

            await enter("grid");

            $("agentInputArea").querySelector(
                '.agent-grid-block[data-module-type="echo"]'
            ).click();

            const changedForm = $("agentInputArea").querySelector(".agent-grid-editor-body .agent-module");
            const changedEditor = changedForm.querySelector("textarea");

            LineEditor.setValue(changedEditor, "grid execution");
            changedEditor.dispatchEvent(new InputEvent("input", { bubbles: true }));

            const outputBeforeCancellation = $("outputText").value;

            $("runButton").click();

            await until(() => $("duplicateExecutionDialog").open,
                "Unsynchronized Grid edits did not participate in duplicate detection");

            equal($("duplicateExecutionMatches").children.length, 3,
                "Duplicate warning did not include all three prior input presentations");

            equal(document.querySelectorAll('.history-entry[data-duplicate-match="true"]').length,
                3, "Duplicate warning did not highlight every matching execution");

            $("duplicateExecutionCancel").click();

            await until(() => !$("runButton").disabled && !$("duplicateExecutionDialog").open,
                "Cancelling edited Grid input did not release preparation");

            equal(value("agentRawInput"), changedRaw,
                "Cancellation unexpectedly synchronized rendered edits into Raw");

            equal(LineEditor.getValue(changedEditor), "grid execution",
                "Cancellation discarded an unsynchronized Grid edit");

            equal($("agentInputArea").querySelector(".agent-grid-editor-body .agent-module"),
                changedForm, "Cancellation recreated the edited Grid form");

            equal($("outputText").value, outputBeforeCancellation,
                "Cancellation of edited Grid input changed output");

            await enter("raw");

            equal(combined("agentRawInput"), exact,
                "Unsynchronized edit did not survive cancellation and conversion to Raw");

            setEditor("agentRawInput", "Replacement live input");

            // Find the current DOM element by its stable history identity.
            // Do not retain a potentially stale element across UI updates.
            const loadButton = [...document.querySelectorAll("[data-history-load]")]
                .find(button => button.dataset.historyLoad === historyId);

            assert(loadButton, `Grid history entry ${historyId} disappeared`);

            loadButton.click();

            await until(() => $("gridInputMode").getAttribute("aria-pressed") === "true",
                `Loading Grid history entry ${historyId} did not restore Grid`);

            equal(AgentUI.getSelection(), selected, "History did not restore Grid selection");

            const restored = $("agentInputArea").querySelector(".agent-grid-editor-body textarea");

            equal(LineEditor.getValue(restored), "grid execution",
                "History did not restore the selected module");

            await enter("raw");

            equal(combined("agentRawInput"), exact, "Grid history did not restore exact source");
        } finally {
            if ($("rawInputMode").getAttribute("aria-pressed") !== "true") {
                await enter("raw");
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
            setEditor("beforeOutput", original.before);
            setEditor("afterOutput", original.after);
        }
    });

    await check("fragment sharing and independent mode restoration preserve exact source", async () => {
        const agentRaw = value("agentRawInput");

        setEditor("beforeOutput", "AGENT OUTPUT PREFIX\r");
        setEditor("afterOutput", "\nAGENT OUTPUT SUFFIX");

        $("shellMode").click();

        equal(value("inputPrefix"), data.shellPrefix, "Shell prefix was not restored");
        equal(value("inputSuffix"), data.shellSuffix, "Shell suffix was not restored");
        equal(value("inputText"), data.shellRaw, "Shell raw input was not restored");
        equal(value("beforeOutput"), "SHELL OUTPUT PREFIX\r\n", "Shell output prefix changed");
        equal(value("afterOutput"), "\r\nSHELL OUTPUT SUFFIX", "Shell output suffix changed");

        $("agentMode").click();

        equal(value("inputPrefix"), data.agentPrefix, "Agent prefix was not restored");
        equal(value("inputSuffix"), data.agentSuffix, "Agent suffix was not restored");
        equal(value("agentRawInput"), agentRaw, "Agent raw input changed");
        equal(value("beforeOutput"), "AGENT OUTPUT PREFIX\r", "Agent output prefix changed");

        const originalConfirm = window.confirm;
        let confirmations = 0;

        try {
            window.confirm = () => {
                confirmations++;
                return false;
            };

            $("shareInputFragments").click();

            assert(!$("shareInputFragments").checked,
                "Cancelled sharing transition still changed the setting.");

            equal(value("inputPrefix"), data.agentPrefix,
                "Cancelled sharing transition changed source");

            window.confirm = () => {
                confirmations++;
                return true;
            };

            $("shareInputFragments").click();

            assert($("shareInputFragments").checked, "Input sharing was not enabled");
            assert(!$("shareOutputFragments").checked, "Input sharing changed output sharing");

            $("shellMode").click();

            equal(value("inputPrefix"), data.agentPrefix, "Shared prefix not visible in Shell");
            equal(value("inputSuffix"), data.agentSuffix, "Shared suffix not visible in Shell");
            equal(value("beforeOutput"), "SHELL OUTPUT PREFIX\r\n", "Output should remain independent");

            $("agentMode").click();
            $("shareInputFragments").click();

            assert(!$("shareInputFragments").checked, "Input sharing was not disabled");

            $("shellMode").click();

            equal(value("inputPrefix"), data.shellPrefix, "Parked Shell prefix was lost");
            equal(value("inputSuffix"), data.shellSuffix, "Parked Shell suffix was lost");

            $("shareOutputFragments").click();

            assert($("shareOutputFragments").checked, "Output sharing was not enabled");
            assert(!$("shareInputFragments").checked, "Output sharing changed input sharing");

            $("agentMode").click();

            equal(value("beforeOutput"), "SHELL OUTPUT PREFIX\r\n", "Shared output prefix missing");
            equal(value("inputPrefix"), data.agentPrefix, "Independent Agent prefix changed");

            $("shellMode").click();
            $("shareOutputFragments").click();
            $("agentMode").click();

            equal(value("beforeOutput"), "AGENT OUTPUT PREFIX\r", "Parked Agent output prefix lost");
            equal(value("afterOutput"), "\nAGENT OUTPUT SUFFIX", "Parked Agent output suffix lost");

            equal(confirmations, 5, "Unexpected conflict confirmation count");

            $("clearButton").click();
            $("shellMode").click();

            equal(value("inputPrefix"), data.shellPrefix, "Clear erased inactive Shell prefix");
            equal(value("inputText"), data.shellRaw, "Clear erased inactive Shell input");
            equal(value("inputSuffix"), data.shellSuffix, "Clear erased inactive Shell suffix");
            equal(value("beforeOutput"), "SHELL OUTPUT PREFIX\r\n", "Clear erased inactive output prefix");
        } finally {
            window.confirm = originalConfirm;
        }
    });

    await check("all Menu preferences are saved through the real settings service", async () => {
        function setSlider(id, value) {
            const input = $(id);
            input.value = String(value);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
        }

        const originalConfirm = window.confirm;

        try {
            window.confirm = () => true;

            if (!$("shareInputFragments").checked) $("shareInputFragments").click();
            if (!$("shareOutputFragments").checked) $("shareOutputFragments").click();

            setSlider("focusDimming", 63);
            setSlider("focusGrayscale", 72);

            setSlider("replaceSameSyntax", 160);
            setSlider("replaceDiffContrast", 83);

            document.querySelector('input[name="replaceDiffHighlight"][value="underline"]').click();
            document.querySelector('input[name="replaceDiffSyntax"][value="diff"]').click();
            document.querySelector('input[name="replaceDiffWhitespace"][value="hidden"]').click();

            await until(() => $("menuSettingsStatus").dataset.state === "success",
                "Menu preferences were not saved.");
        } finally {
            window.confirm = originalConfirm;
        }
    });

    await check("Shell duplicates require per-attempt approval and reject stale confirmations", async () => {
        $("shellMode").click();

        const source = "Write-Output 'duplicate-shell-verification'";
        const rootA = "C:/DuplicateA";
        const rootB = "C:/DuplicateB";

        const root = $("rootFolder");
        const dialog = $("duplicateExecutionDialog");
        const runButton = $("runButton");
        const cancel = $("duplicateExecutionCancel");
        const confirm = $("duplicateExecutionConfirm");

        const original = {
            prefix: value("inputPrefix"),
            raw: value("inputText"),
            suffix: value("inputSuffix"),
            root: root.value,
            rootDirty: root.dataset.rootDirty
        };

        function historyIds() {
            return [...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad).join(",");
        }

        function highlights() {
            return document.querySelectorAll('.history-entry[data-duplicate-match="true"]');
        }

        async function waitForResolution() {
            await until(() => !dialog.open && !runButton.disabled,
                "Duplicate attempt did not finish");
        }

        async function runNewSource() {
            runButton.click();

            assert(runButton.disabled, "Run did not begin preparation");

            await until(() => dialog.open || (!runButton.disabled
                && $("status").textContent === "Finished · exit 0"),
                "New Shell input did not complete");

            assert(!dialog.open, "New Shell input was incorrectly classified as a duplicate");
        }

        async function openDuplicate(expectedMatches) {
            runButton.click();

            await until(() => dialog.open, "Shell duplicate warning did not open");

            assert(runButton.disabled, "Run is enabled during duplicate confirmation");
            equal(document.activeElement, cancel, "Cancel is not the default focus");

            equal($("duplicateExecutionMatches").children.length, expectedMatches,
                "Incorrect number of matching previous executions");

            equal(highlights().length, expectedMatches,
                "Not all duplicate history entries were highlighted");
        }

        try {
            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("inputText", source);

            // The execution backend is simulated. These roots need not
            // exist, and must not be written to the real root config.
            root.value = rootA;
            root.dataset.rootDirty = "false";

            await runNewSource();

            const initialHistory = historyIds();
            const initialOutput = $("outputText").value;

            // Escape generates the native dialog cancel event. Dispatch
            // the same event here to verify the cancellation handler.
            await openDuplicate(1);

            dialog.dispatchEvent(new Event("cancel", { cancelable: true }));

            await waitForResolution();

            equal($("status").textContent, "Duplicate execution cancelled",
                "Native dialog cancellation did not abort execution");

            equal(historyIds(), initialHistory, "Cancellation changed history");
            equal($("outputText").value, initialOutput, "Cancellation changed output");
            equal(highlights().length, 0, "Cancellation left history highlights");

            // Merely dismissing the modal with a misleading return value
            // cannot authorize execution.
            await openDuplicate(1);

            dialog.close("run-again");

            await waitForResolution();

            equal($("status").textContent, "Duplicate execution cancelled",
                "Programmatic dismissal authorized a rerun");

            equal(historyIds(), initialHistory, "Dismissal created a history entry");

            // Approval must be invalid if input changes while the modal
            // is open, including changes caused by asynchronous code.
            await openDuplicate(1);

            setEditor("inputText", source + " ");

            confirm.click();

            await waitForResolution();

            equal($("status").textContent, "Input changed during confirmation; press Run again.",
                "Changed source was not rejected");

            equal(value("inputText"), source + " ", "Rejected approval discarded the edited input");
            equal(historyIds(), initialHistory, "Rejected approval created history");
            equal($("outputText").value, initialOutput, "Rejected approval changed output");

            setEditor("inputText", source);

            // A root change during confirmation also invalidates the
            // attempt rather than changing the approved destination.
            await openDuplicate(1);

            root.value = rootB;

            confirm.click();

            await waitForResolution();

            equal($("status").textContent, "Root folder changed during confirmation; press Run again.",
                "Changed root was not rejected");

            equal(root.value, rootB, "Rejected approval reverted the current root");
            equal(historyIds(), initialHistory, "Changed root created history");
            equal($("outputText").value, initialOutput, "Changed root changed output");

            // Starting a fresh attempt in the new root must still warn.
            await openDuplicate(1);

            equal($("duplicateExecutionRoot").textContent, rootB,
                "Dialog did not display the current root");

            equal($("duplicateExecutionMatches").querySelector(".duplicate-match-root").textContent,
                rootA, "Dialog did not display the previous root");

            for (let index = 0; index < 3; index++) {
                runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }

            confirm.click();

            await until(() => !dialog.open && !runButton.disabled
                && $("status").textContent === "Finished · exit 0",
                "Confirmed Shell duplicate did not complete");

            assert(historyIds() !== initialHistory, "Approved duplicate did not create history");

            equal(highlights().length, 0, "Confirmed duplicate left transient highlights");

            const confirmedHistory = historyIds();
            const confirmedOutput = $("outputText").value;

            // Confirmation is consumed by one attempt. Repeating the
            // same input again must warn about both retained executions.
            await openDuplicate(2);

            const previousRoots = [...$("duplicateExecutionMatches")
                .querySelectorAll(".duplicate-match-root")]
                .map(element => element.textContent);

            equal(previousRoots.join(","), `${rootB},${rootA}`,
                "Matching runs were not listed newest first");

            cancel.click();

            await waitForResolution();

            equal(historyIds(), confirmedHistory, "Repeated cancellation changed history");
            equal($("outputText").value, confirmedOutput, "Repeated cancellation changed output");

            // Whitespace differences count as different exact source.
            setEditor("inputText", source + " ");

            await runNewSource();
        } finally {
            if (dialog.open) {
                cancel.click();
                await waitForResolution();
            }

            setEditor("inputPrefix", original.prefix);
            setEditor("inputText", original.raw);
            setEditor("inputSuffix", original.suffix);

            root.value = original.root;

            if (original.rootDirty === undefined) delete root.dataset.rootDirty;
            else root.dataset.rootDirty = original.rootDirty;
        }
    });

    await check("Live diagnostics decorate exact source ranges without executing input", async () => {
        $("shellMode").click();

        const original = {
            prefix: value("inputPrefix"),
            raw: value("inputText"),
            suffix: value("inputSuffix")
        };

        const previousOutput = $("outputText").value;
        const previousHistory = [...document.querySelectorAll("[data-history-load]")]
            .map(button => button.dataset.historyLoad).join(",");

        const indicator = $("inputDiagnostics");

        async function expectState(state) {
            await until(() => indicator.dataset.state === state,
                `Expected diagnostic state '${state}', received '${indicator.dataset.state}'`);
        }

        function editorContainer(id) {
            return LineEditor.getContainer($(id));
        }

        try {
            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");

            const invalid = "# Unicode example 😀\r\n\tDIAGNOSTIC_TEST_INVALID\r\n"
                + "# " + "Long horizontal scrolling fixture ".repeat(30) + "\r\n"
                + Array.from({ length: 30 }, (_, index) => `# Line ${index}`).join("\r\n");

            setEditor("inputText", invalid);

            await expectState("error");

            const wrapper = editorContainer("inputText");
            const marker = wrapper.querySelector(".diagnostic-gutter-marker");
            const underline = wrapper.querySelector(".diagnostic-range");
            const mirror = wrapper.querySelector(".line-editor-diagnostic-content");

            assert(marker, "Shell diagnostic gutter marker missing");
            assert(underline, "Shell diagnostic underline missing");

            equal(marker.dataset.row, "1", "Incorrect diagnostic gutter row");
            equal(marker.dataset.severity, "error", "Incorrect marker severity");
            equal(underline.textContent, "DIAGNOSTIC_TEST_INVALID", "Incorrect underline range");
            equal(mirror.textContent, $("inputText").value, "Decoration changed mirrored text");
            equal(value("inputText"), invalid, "Decoration changed physical source");

            assert(marker.title.includes("Simulated Shell syntax error"),
                "Diagnostic details unavailable");

            await until(() => ready("inputText"),
                "Syntax highlighting was unavailable for geometry comparison");

            const syntaxMirror = wrapper.querySelector(".line-editor-highlight-content");
            const diagnosticStart = $("inputText").value.indexOf("DIAGNOSTIC_TEST_INVALID");
            const diagnosticEnd = diagnosticStart + "DIAGNOSTIC_TEST_INVALID".length;

            function textRange(element, start, end) {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                const range = document.createRange();

                let position = 0;
                let foundStart = false;
                let node;

                while ((node = walker.nextNode())) {
                    const next = position + node.length;

                    if (!foundStart && start >= position && start < next) {
                        range.setStart(node, start - position);
                        foundStart = true;
                    }

                    if (foundStart && end > position && end <= next) {
                        range.setEnd(node, end - position);
                        return range;
                    }

                    position = next;
                }

                throw new Error("Unable to locate mirror text range.");
            }

            function assertDecorationAlignment() {
                const syntaxRange = textRange(syntaxMirror, diagnosticStart, diagnosticEnd);
                const decorationRange = document.createRange();

                decorationRange.selectNodeContents(underline);

                const expected = syntaxRange.getBoundingClientRect();
                const actual = decorationRange.getBoundingClientRect();

                assert(expected.width > 0 && actual.width > 0,
                    "Diagnostic geometry was not measurable");

                for (const coordinate of ["left", "right", "top", "bottom"]) {
                    assert(Math.abs(actual[coordinate] - expected[coordinate]) < 1.5,
                        `Diagnostic ${coordinate} differs from syntax text: ${actual[coordinate]} vs ${expected[coordinate]}`);
                }
            }

            assertDecorationAlignment();

            marker.click();

            equal($("inputText").selectionStart,
                $("inputText").value.indexOf("DIAGNOSTIC_TEST_INVALID"),
                "Gutter selection start was incorrect");

            equal($("inputText").selectionEnd,
                $("inputText").value.indexOf("DIAGNOSTIC_TEST_INVALID") + "DIAGNOSTIC_TEST_INVALID".length,
                "Gutter selection end was incorrect");

            $("inputText").scrollTop = 42;
            $("inputText").scrollLeft = 28;
            $("inputText").dispatchEvent(new Event("scroll"));

            const scrollTop = $("inputText").scrollTop;
            const scrollLeft = $("inputText").scrollLeft;
            const rail = wrapper.querySelector(".line-editor-diagnostic-rail");

            assert(scrollTop > 0, "Test fixture did not produce vertical scrolling");
            assert(scrollLeft > 0, "Test fixture did not produce horizontal scrolling");

            function assertCoordinate(actual, expected, message) {
                assert(Number.isFinite(actual) && Math.abs(actual - expected) < 0.01,
                    `${message}: expected ${expected}px, received ${actual}px`);
            }

            const railTransform = new DOMMatrixReadOnly(getComputedStyle(rail).transform);
            const mirrorTransform = new DOMMatrixReadOnly(getComputedStyle(mirror).transform);

            assertCoordinate(railTransform.m41, 0,
                "Diagnostic rail moved horizontally");

            assertCoordinate(railTransform.m42, -scrollTop,
                "Diagnostic rail did not follow vertical scrolling");

            assertCoordinate(mirrorTransform.m41, -scrollLeft,
                "Diagnostic underline did not follow horizontal scrolling");

            assertCoordinate(mirrorTransform.m42, -scrollTop,
                "Diagnostic underline did not follow vertical scrolling");

            assertDecorationAlignment();

            setEditor("inputText", invalid.replace("DIAGNOSTIC_TEST_INVALID", "# Corrected"));

            assert(!wrapper.querySelector(".diagnostic-gutter-marker"),
                "Old marker remained after a source edit");

            await expectState("valid");

            assert(!wrapper.querySelector(".diagnostic-range"),
                "Corrected source retained an underline");

            $("agentMode").click();

            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", '~~:read path="unfinished');
            setEditor("inputSuffix", "@agent-end");

            await expectState("error");

            const agentWrapper = editorContainer("agentRawInput");
            const agentUnderline = agentWrapper.querySelector(".diagnostic-range");

            assert(agentUnderline, "Agent syntax underline missing");
            equal(agentUnderline.textContent, '"unfinished', "Agent parser range was not preserved");

            setEditor("agentRawInput", "~~:read path=");

            await expectState("error");

            assert(agentWrapper.querySelector(".diagnostic-point"),
                "Zero-length missing argument diagnostic was not visible");

            setEditor("agentRawInput", "~~:echo example");
            setEditor("inputSuffix", "");

            await expectState("error");

            assert(agentWrapper.querySelector(".diagnostic-point"),
                "End-of-document error did not produce an insertion marker");

            setEditor("inputSuffix", "@agent-end\n@agent-end");

            await expectState("error");

            assert(editorContainer("inputSuffix").querySelector(".diagnostic-gutter-marker"),
                "Diagnostic in the suffix editor was not projected correctly");

            setEditor("inputSuffix", "@agent-end");
            setEditor("agentRawInput", "Unknown content.\n~~:echo example");

            await expectState("warning");

            const warning = agentWrapper.querySelector(".diagnostic-gutter-marker");

            equal(warning?.dataset.severity, "warning", "Unknown content was not a warning");
            assert(!$("runButton").disabled, "Unknown content unexpectedly blocked Run");

            equal($("outputText").value, previousOutput, "Live validation changed previous output");

            equal([...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad).join(","),
                previousHistory, "Live validation created an execution history entry");
        } finally {
            $("shellMode").click();

            setEditor("inputPrefix", original.prefix);
            setEditor("inputText", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Tools and Grid diagnostics follow unsynchronized rendered edits", async () => {
        $("agentMode").click();

        const area = $("agentInputArea");
        const indicator = $("inputDiagnostics");
        const rawSource = "~~:echo first\nUnknown content.\n~~:exec Write-Output last";

        async function enter(view) {
            $(`${view}InputMode`).click();

            await until(() => $(`${view}InputMode`).getAttribute("aria-pressed") === "true",
                `Could not enter ${view} mode`);
        }

        async function expectState(state) {
            await until(() => indicator.dataset.state === state,
                `Expected rendered diagnostic state '${state}'`);
        }

        function form(type) {
            return area.querySelector(`.agent-module[data-module-type="${type}"]`);
        }

        function block(type) {
            return area.querySelector(`.agent-grid-block[data-module-type="${type}"]`);
        }

        function edit(editor, source) {
            LineEditor.setValue(editor, source);
            editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", rawSource);
            setEditor("inputSuffix", "@agent-end");

            await expectState("warning");

            await enter("tools");

            await until(() => form("unknown")?.dataset.diagnosticSeverity === "warning",
                "Tools view did not identify unknown content");

            const echoForm = form("echo");

            echoForm.querySelector(".agent-module-header").click();

            const echoEditor = echoForm.querySelector("textarea");

            edit(echoEditor, "A substantially longer first message");

            await expectState("warning");

            equal(form("unknown").dataset.diagnosticSeverity, "warning",
                "An earlier edit displaced the unknown-content diagnostic");

            equal(value("agentRawInput"), rawSource,
                "Live validation unexpectedly synchronized unsaved Tools edits");

            await enter("grid");

            await until(() => block("unknown")?.dataset.diagnosticSeverity === "warning",
                "Grid did not highlight the matching unknown module");

            assert(block("unknown").title.includes("Unknown content"),
                "Grid diagnostic details were missing");

            block("exec").click();

            const execForm = form("exec");
            const execEditor = execForm.querySelector("textarea");

            assert(execEditor, "Exec editor unavailable");

            edit(execEditor, "");

            await expectState("error");

            equal(block("exec").dataset.diagnosticSeverity, "error",
                "Grid did not highlight the invalid invocation");

            equal(execForm.dataset.diagnosticSeverity, "error",
                "Selected Grid editor did not display its error");

            assert(execForm.dataset.diagnosticMessage.includes("Exec requires"),
                "Selected Grid diagnostic message was incorrect");

            assert(!block("unknown").dataset.diagnosticSeverity,
                "Previous warning remained after a fatal parse error");

            block("echo").click();
            block("exec").click();

            equal(form("exec"), execForm, "Selecting another block recreated the invalid form");
            equal(LineEditor.getValue(execEditor), "", "Selecting another block discarded invalid input");

            edit(execEditor, "Write-Output corrected");

            await expectState("warning");

            assert(!block("exec").dataset.diagnosticSeverity,
                "Corrected Grid module retained its error");

            equal(block("unknown").dataset.diagnosticSeverity, "warning",
                "Unknown-content warning was not restored");

            await enter("tools");

            equal(form("echo"), echoForm, "Live diagnostics recreated the Tools editor");
            equal(form("unknown").dataset.diagnosticSeverity, "warning",
                "Tools diagnostic disappeared after switching from Grid");

            await enter("raw");

            equal(value("agentRawInput"),
                "~~:echo A substantially longer first message\nUnknown content.\n~~:exec Write-Output corrected",
                "Live diagnostics modified serialized rendered input");

            await until(() => LineEditor.getContainer($("agentRawInput"))
                .querySelector('.diagnostic-gutter-marker[data-severity="warning"]'),
                "Raw diagnostic was not restored after leaving rendered input");

            // Both native and unavailable script tools remain editable.
            const previousRaw = value("agentRawInput");
            const linux = window.copyTerminal.platform === "linux";
            const unavailable = linux ? "pwsh" : "bash";
            const native = linux ? "bash" : "pwsh";
            const fence = String.fromCharCode(96).repeat(3);
            const scriptSource = [
                `~~:${native}`, fence, "echo native", fence,
                `~~:${unavailable}`, fence, "echo unavailable", fence
            ].join("\n");

            setEditor("agentRawInput", scriptSource);
            await expectState("warning");

            await until(() => [...LineEditor.getContainer($("agentRawInput"))
                .querySelectorAll(".diagnostic-range")]
                .some(element => element.textContent === `~~:${unavailable}`),
                "Unavailable tool warning did not identify its Raw invocation");

            assert(!$("runButton").disabled, "Platform advisory blocked execution");
            await enter("tools");

            await until(() => form(unavailable)?.dataset.diagnosticSeverity === "warning",
                "Tools view did not identify the unavailable script tool");

            assert(form(native), "Native script editor was missing");
            assert(!form(native).dataset.diagnosticSeverity, "Native script tool received a platform warning");
            assert(form(unavailable).dataset.diagnosticMessage.includes("unavailable"),
                "Platform diagnostic explanation was missing");

            await enter("grid");

            await until(() => block(unavailable)?.dataset.diagnosticSeverity === "warning",
                "Grid did not identify the unavailable script tool");

            assert(!block(native).dataset.diagnosticSeverity, "Native Grid tool received a platform warning");
            assert(block(unavailable).title.includes("unavailable"), "Grid platform explanation was missing");

            block(unavailable).click();
            assert(form(unavailable).querySelector("textarea"), "Unavailable script could not be edited");

            await enter("raw");
            equal(value("agentRawInput"), scriptSource, "Platform advisory changed script source");
            setEditor("agentRawInput", previousRaw);
            await expectState("warning");
        } finally {
            if ($("rawInputMode").getAttribute("aria-pressed") !== "true") {
                await enter("raw");
            }

            $("shellMode").click();
        }
    });

    await check("Delayed diagnostics cannot overwrite a newer execution mode", async () => {
        $("shellMode").click();

        const indicator = $("inputDiagnostics");

        const original = {
            prefix: value("inputPrefix"),
            raw: value("inputText"),
            suffix: value("inputSuffix")
        };

        const previousOutput = $("outputText").value;
        const previousStatus = $("status").textContent;

        const previousHistory = [...document.querySelectorAll("[data-history-load]")]
            .map(button => button.dataset.historyLoad).join(",");

        const observedStates = [];

        const observer = new MutationObserver(records => {
            observedStates.push(...records.map(record => record.oldValue));
            observedStates.push(indicator.dataset.state);
        });

        try {
            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("inputText", "DIAGNOSTIC_TEST_UNAVAILABLE");

            await until(() => indicator.dataset.state === "unavailable",
                "Unavailable validator response was not displayed");

            assert(indicator.title.includes("Simulated validator unavailable"),
                "Unavailable validation did not provide its reason");

            assert(!LineEditor.getContainer($("inputText"))
                .querySelector(".diagnostic-gutter-marker"),
                "Unavailable validation produced a false syntax error");

            setEditor("inputText", "DIAGNOSTIC_TEST_INVALID_SLOW");

            await until(() => indicator.dataset.state === "pending",
                "Delayed validation did not enter pending state");

            // The main-process test handler delays this result by 1600 ms.
            // Allow the 400 ms debounce to dispatch the request first.
            await sleep(800);

            assert(indicator.dataset.state === "pending",
                "Delayed diagnostic fixture completed unexpectedly early");

            observer.observe(indicator, {
                attributes: true,
                attributeFilter: ["data-state"],
                attributeOldValue: true
            });

            $("agentMode").click();

            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "~~:echo latest diagnostic snapshot");
            setEditor("inputSuffix", "@agent-end");

            await until(() => indicator.dataset.state === "valid",
                "Latest Agent source did not receive its validation result");

            assert(!observedStates.includes("error"),
                "An outdated Shell diagnostic was published after the mode switch");

            assert(!LineEditor.getContainer($("agentRawInput"))
                .querySelector(".diagnostic-gutter-marker"),
                "Old Shell diagnostic appeared in the Agent editor");

            assert(!LineEditor.getContainer($("inputText"))
                .querySelector(".diagnostic-gutter-marker"),
                "Old Shell diagnostic remained in the hidden editor");

            equal($("outputText").value, previousOutput,
                "Live validation changed previous execution output");

            equal($("status").textContent, previousStatus,
                "Live validation changed execution status");

            equal([...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad).join(","),
                previousHistory, "Live validation created a history entry");
        } finally {
            observer.disconnect();

            $("shellMode").click();

            setEditor("inputPrefix", original.prefix);
            setEditor("inputText", original.raw);
            setEditor("inputSuffix", original.suffix);
        }
    });

    await check("Output highlights preserve streaming selection, exact text, clipboard and history", async () => {
        $("agentMode").click();

        const editor = $("outputText");
        const wrapper = LineEditor.getContainer(editor);

        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix"),
            before: value("beforeOutput"),
            after: value("afterOutput")
        };

        const previousHistory = new Set(
            [...document.querySelectorAll("[data-history-load]")]
                .map(button => button.dataset.historyLoad)
        );

        function findNewHistory() {
            return [...document.querySelectorAll("[data-history-load]")]
                .find(button => !previousHistory.has(button.dataset.historyLoad));
        }

        function assertMirror() {
            const mirror = wrapper.querySelector(".line-editor-highlight-content");

            assert(ready("outputText"), "Expected visible output projection");
            assert(mirror, "Output syntax mirror is missing");

            // The editor may append an extra display-only trailing newline.
            const text = mirror.textContent;

            assert(text === editor.value || text === editor.value + "\n",
                "Output syntax mirror does not match the textarea");
        }

        function tokenText(type) {
            return [...wrapper.querySelectorAll(`.syntax-${type}`)]
                .map(element => element.textContent).join("");
        }

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "~~:echo output-highlight-verification");
            setEditor("inputSuffix", "@agent-end");

            setEditor("beforeOutput", "USER PREFIX\r\n");
            setEditor("afterOutput", "USER SUFFIX\r\n");

            $("processedOutputMode").click();
            $("runButton").click();

            await until(() => ready("outputText")
                && editor.value.includes("Ordinary line 59"),
                "Initial streaming output was not highlighted");

            assertMirror();

            assert(tokenText("output-heading").includes("RUN OUTPUT"),
                "Run heading missing");

            assert(tokenText("agent-tool").includes("~~:read"),
                "Agent invocation was not highlighted");

            assert(tokenText("keyword").includes("const"),
                "Read output did not use JavaScript syntax");

            assert(tokenText("comment").includes("First line\nSecond line"),
                "Multiline code context was lost");

            const selected = editor.value.indexOf("Ordinary output");

            editor.focus();
            editor.setSelectionRange(selected, selected + "Ordinary".length);
            editor.scrollTop = 0;
            editor.dispatchEvent(new Event("scroll"));

            await until(() => $("status").textContent === "Finished · exit 0",
                "Streaming output fixture did not finish");

            assertMirror();

            equal(editor.selectionStart, selected,
                "Streaming output changed selection start");

            equal(editor.selectionEnd, selected + "Ordinary".length,
                "Streaming output changed selection end");

            assert(editor.scrollTop <= 1,
                "Streaming output forced scrolling despite active selection");

            assert(tokenText("ansi-fg-32").includes("Green output"),
                "Split ANSI sequence did not receive foreground styling");

            assert(!editor.value.includes("\x1b"),
                "ANSI styling escape remained visible in Processed output");

            assert(!editor.value.includes("[32m"),
                "ANSI foreground parameters remained visible");

            assert(!editor.value.includes("[0m"),
                "ANSI reset parameters remained visible");

            assert(editor.value.includes("Green output\n"),
                "Removing ANSI sequences altered the visible text");

            assert(!hasToken("outputText", "ansi-control"),
                "Hidden ANSI styling sequences still occupied the syntax overlay");

            assertMirror();

            assert(tokenText("output-compression").includes("[BLANK_LINES count=8]"),
                "Processed compression marker is not highlighted");

            assert(tokenText("output-success").includes("A "),
                "Git addition status is not highlighted");

            assert(tokenText("output-success").includes("[exec exit 0]"),
                "Successful exit status is not highlighted");

            const errors = tokenText("output-error");

            assert(errors.includes(" D"), "Git deletion status is not highlighted");
            assert(errors.includes("Simulated failure detail"), "Structured error is not highlighted");
            assert(!errors.includes("Literal example"), "Ordinary output was misclassified as an error");

            const processed = editor.value;

            assert(processed.startsWith("USER PREFIX\n"), "Output prefix was lost");
            assert(processed.endsWith("USER SUFFIX\n"), "Output suffix was lost");

            const color = getComputedStyle(
                wrapper.querySelector(".syntax-output-heading")).color;

            equal(color, "rgb(145, 193, 242)", "Output heading stylesheet not applied");

            equal(getComputedStyle(editor).color, "rgba(0, 0, 0, 0)",
                "Native textarea obscures the syntax overlay");

            $("copyButton").click();

            await until(() => $("status").textContent === "Output copied",
                "Processed clipboard request failed");

            $("rawOutputMode").click();

            assertMirror();

            const raw = editor.value;

            assert(!raw.includes("[BLANK_LINES count=8]"),
                "Processed-only marker appeared in Raw");

            assert(!hasToken("outputText", "output-compression"),
                "Processed compression decoration leaked into Raw");

            assert(hasToken("outputText", "keyword"),
                "Raw read output lost language metadata");

            assert(hasToken("outputText", "ansi-fg-32"),
                "Raw output lost ANSI foreground styling");

            assert(!editor.value.includes("\x1b"),
                "ANSI styling sequences remained visible in Raw output");

            assert(editor.value.includes("Green output\n"),
                "Raw output lost the ANSI-formatted text");

            assertMirror();

            $("copyButton").click();

            await until(() => $("status").textContent === "Output copied",
                "Raw clipboard request failed");

            const historical = findNewHistory();

            assert(historical, "The output fixture was not retained in history");

            $("processedOutputMode").click();
            equal(editor.value, processed, "Processed output changed after switching");

            $("clearButton").click();
            equal(editor.value, "", "Clear did not reset output");
            assert(!ready("outputText"), "Clear retained the previous syntax projection");

            historical.click();

            // The history list may rebuild its elements during Clear.
            // If the original button is detached, find the retained entry again.
            if (!editor.value) {
                const restoredButton = findNewHistory();

                assert(restoredButton, "Historical output was evicted");
                restoredButton.click();
            }

            $("processedOutputMode").click();

            equal(editor.value, processed, "History changed processed output");
            assertMirror();
            assert(hasToken("outputText", "output-compression"),
                "History lost processed compression metadata");

            $("rawOutputMode").click();

            equal(editor.value, raw, "History changed raw output");
            assertMirror();
            assert(hasToken("outputText", "keyword"),
                "History lost raw source language metadata");

            const navigationEntry = findNewHistory();

            assert(navigationEntry, "Navigation history entry missing");

            const historyId = navigationEntry.dataset.historyLoad;

            function navigationRow() {
                return document.querySelector(
                    `[data-history-navigate="${historyId}"][data-history-node="agent-tool-1"]`
                );
            }

            function navigate() {
                const row = navigationRow();

                assert(row, "History tool navigation button missing");

                row.click();

                equal(row.dataset.navigationSelected, "true",
                    "History tool was not selected");
            }

            async function enterInputView(id) {
                $(id).click();

                await until(() => $(id).getAttribute("aria-pressed") === "true",
                    `Could not enter ${id} for history navigation`);
            }

            await enterInputView("rawInputMode");

            const input = $("agentRawInput");
            const command = "~~:echo output-highlight-verification";
            const initialSource = combined("agentRawInput");

            // Collapse Input using its right splitter.
            $("mainSplitter").dispatchEvent(new KeyboardEvent("keydown", {
                key: "Home", bubbles: true, cancelable: true
            }));

            equal($("inputPanel").dataset.collapsed, "true",
                "Could not collapse Input for navigation fixture");

            const button = navigationRow();

            button.focus({ preventScroll: true });
            navigate();

            equal($("inputPanel").dataset.collapsed, "false",
                "History navigation did not reveal Input");

            equal(input.value.slice(input.selectionStart, input.selectionEnd).trim(),
                command, "History navigation selected the wrong source");

            equal(document.activeElement, button,
                "Input navigation unnecessarily moved keyboard focus");

            assert(LineEditor.getContainer(input).querySelector(".history-range-band"),
                "Raw history selection did not have a persistent highlight");

            equal(combined("agentRawInput"), initialSource,
                "History navigation changed the input source");

            // Redistribute the same combined source into a folded prefix.
            setEditor("inputPrefix", "@agent-start\n" + command);
            setEditor("agentRawInput", "");
            setEditor("inputSuffix", "@agent-end");

            equal(combined("agentRawInput"), initialSource,
                "Redistribution changed the combined source");

            const prefixBlock = $("inputPrefixBlock");

            if (prefixBlock.dataset.collapsed !== "true") {
                prefixBlock.querySelector(".stack-block-title").click();
            }

            equal(prefixBlock.dataset.collapsed, "true",
                "Prefix was not folded before navigation");

            navigate();

            equal(prefixBlock.dataset.collapsed, "false",
                "History navigation did not reveal the prefix editor");

            const prefixEditor = $("inputPrefix");

            equal(prefixEditor.value.slice(prefixEditor.selectionStart, prefixEditor.selectionEnd).trim(),
                command, "Prefix navigation selected the wrong invocation");

            assert(LineEditor.getContainer(prefixEditor).querySelector(".history-range-band"),
                "Prefix navigation highlight was missing");

            // Restore the original fragment arrangement.
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", command);
            setEditor("inputSuffix", "@agent-end");

            await enterInputView("toolsInputMode");

            const index = AgentUI.getOriginalModules()
                .findIndex(module => module.type === "echo");

            assert(index >= 0, "Historical tool module missing");

            const form = $("agentInputArea").querySelectorAll(".agent-module")[index];
            const content = form.querySelector(".agent-module-content");
            const header = form.querySelector(".agent-module-header");

            if (!content.hidden) header.click();

            navigate();

            equal(AgentUI.getSelection(), index,
                "Tools navigation selected the wrong module");

            equal(content.hidden, false,
                "Tools navigation did not expand the corresponding form");

            equal(form.dataset.historyTarget, "true",
                "Tools navigation did not mark the selected form");

            await enterInputView("gridInputMode");

            navigate();

            equal(AgentUI.getSelection(), index,
                "Grid navigation selected the wrong module");

            const block = $("agentInputArea").querySelector(
                `.agent-grid-block[data-module-index="${index}"]`
            );

            assert(block, "Corresponding Grid block missing");

            equal(block.dataset.historyTarget, "true",
                "Grid navigation did not mark its corresponding block");

            assert($("agentInputArea").contains(form),
                "Grid navigation rebuilt the existing tool form");

            await enterInputView("rawInputMode");

            navigate();

            setEditor("agentRawInput", command + " edited");

            assert(!LineEditor.getContainer(input).querySelector(".history-range-band"),
                "Editing the source retained a stale history highlight");

            const edited = input.value;

            navigationRow().click();

            equal(input.value, edited,
                "History navigation overwrote unsaved source");

            assert($("status").textContent.includes("Current input differs"),
                "Modified source did not receive a navigation guard");

            equal(navigationRow().dataset.navigationSelected, "false",
                "Rejected navigation selected a stale history target");

            setEditor("agentRawInput", command);

            navigate();

            equal(combined("agentRawInput"), initialSource,
                "Input navigation changed the execution snapshot");

            equal($("rawOutputMode").getAttribute("aria-pressed"), "true",
                "Input navigation changed the chosen output representation");

            // The first owned interval contains physical ANSI controls,
            // but its native selection must contain only visible text.
            equal(editor.value.slice(editor.selectionStart, editor.selectionEnd),
                "Green output\n", "Raw navigation selected incorrect visible coordinates");

            equal(editor.selectionStart, editor.value.indexOf("Green output"),
                "Raw navigation did not account for CRLF and ANSI offsets");

            equal(wrapper.querySelectorAll(".history-range-band").length, 2,
                "Disjoint Raw ownership intervals were not independently highlighted");

            assert(editor.scrollTop > 0,
                "Raw output navigation did not scroll toward the selected invocation");

            assertMirror();

            const rawTarget = RunHistory.getOutputTarget(Number(historyId),
                "agent-tool-1", "raw", 0);

            equal(rawTarget, null, "History accepted mismatched output source length");

            $("processedOutputMode").click();

            equal(editor.value.slice(editor.selectionStart, editor.selectionEnd),
                "Green output\n", "Processed navigation selected incorrect visible coordinates");

            equal(wrapper.querySelectorAll(".history-range-band").length, 2,
                "Processed compression interval lost its navigation highlight");

            assert(editor.value.includes("[BLANK_LINES count=8]"),
                "Processed navigation changed compressed output");

            equal(navigationRow().dataset.navigationSelected, "true",
                "Switching output representations lost the selected History entry");

            assertMirror();

            $("rawOutputMode").click();

            equal(editor.value.slice(editor.selectionStart, editor.selectionEnd),
                "Green output\n", "Returning to Raw lost the navigation target");

            equal(combined("agentRawInput"), initialSource,
                "Output navigation modified the input snapshot");
        } finally {
            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
            setEditor("beforeOutput", original.before);
            setEditor("afterOutput", original.after);
            $("processedOutputMode").click();
        }
    });

    await check("Large Raw output falls back without disabling smaller Processed output", async () => {
        $("agentMode").click();

        const editor = $("outputText");

        const original = {
            prefix: value("inputPrefix"),
            raw: value("agentRawInput"),
            suffix: value("inputSuffix"),
            before: value("beforeOutput"),
            after: value("afterOutput")
        };

        try {
            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "~~:echo output-large-verification");
            setEditor("inputSuffix", "@agent-end");

            setEditor("beforeOutput", "");
            setEditor("afterOutput", "");

            const previousRuns = new Set(
                Array.from(document.querySelectorAll("[data-history-navigate]"),
                    element => element.dataset.historyNavigate)
            );

            function currentToolRow() {
                return Array.from(document.querySelectorAll(
                    '[data-history-navigate][data-history-node="agent-tool-1"]'
                )).find(element => !previousRuns.has(element.dataset.historyNavigate));
            }

            $("processedOutputMode").click();
            $("runButton").click();

            await until(() => editor.value.includes("RUN OUTPUT") && currentToolRow(),
                "Initial delayed-output navigation fixture was not ready");

            currentToolRow().click();

            assert($("outputCenterTitle").textContent.includes("not available yet"),
                "Unemitted processed output did not report its pending state");

            equal(currentToolRow().dataset.navigationSelected, "true",
                "Pending invocation was not retained as the navigation target");

            equal(LineEditor.getContainer(editor).querySelectorAll(".history-range-band").length, 0,
                "Pending output acquired an invented highlight");

            await until(() => $("status").textContent === "Finished · exit 0",
                "Large-output fixture did not finish");

            equal(editor.value.slice(editor.selectionStart, editor.selectionEnd),
                "…\n", "Delayed processed output was not automatically selected");

            assert(!$("outputCenterTitle").textContent.includes("not available yet"),
                "Completed execution retained a stale pending message");

            assert(LineEditor.getContainer(editor).querySelector(".history-range-band"),
                "Delayed processed output did not acquire a navigation highlight");

            equal(currentToolRow().dataset.navigationSelected, "true",
                "Execution completion lost the selected invocation");

            $("rawOutputMode").click();

            const expectedSelection = ("x".repeat(100) + "\n").repeat(2500);

            assert(editor.value.slice(editor.selectionStart, editor.selectionEnd) === expectedSelection,
                "Oversized Raw navigation selected an incorrect range");

            assert(LineEditor.getContainer(editor).querySelector(".history-range-band"),
                "Oversized output did not retain an independent navigation highlight");

            equal(editor.selectionStart, "========== RUN OUTPUT ==========\n".length,
                "Oversized output navigation included the unowned run heading");

            const expected = "========== RUN OUTPUT ==========\n"
                + ("x".repeat(100) + "\n").repeat(2500)
                + "[exec exit 0]\n";

            assert(editor.value === expected, "Large Raw output was altered or truncated");

            assert(!ready("outputText"),
                "Oversized Raw output did not use plain-text fallback");

            assert(getComputedStyle(editor).color !== "rgba(0, 0, 0, 0)",
                "Plain-text fallback made Raw output invisible");

            $("copyButton").click();

            await until(() => $("status").textContent === "Output copied",
                "Large Raw clipboard request failed");

            $("processedOutputMode").click();

            equal(editor.value,
                "========== RUN OUTPUT ==========\n…\n[exec exit 0]\n",
                "Large Raw output affected Processed text");

            assert(ready("outputText"), "Small Processed output did not retain highlighting");

            assert(hasToken("outputText", "output-truncation"),
                "Processed truncation metadata was lost");

            assert(hasToken("outputText", "output-success"),
                "Processed exit status was lost");

            $("copyButton").click();

            await until(() => $("status").textContent === "Output copied",
                "Small Processed clipboard request failed");

            $("rawOutputMode").click();

            assert(editor.value === expected, "Switching views lost large Raw output");
            assert(!ready("outputText"), "Raw fallback did not survive a view switch");
        } finally {
            setEditor("inputPrefix", original.prefix);
            setEditor("agentRawInput", original.raw);
            setEditor("inputSuffix", original.suffix);
            setEditor("beforeOutput", original.before);
            setEditor("afterOutput", original.after);
            $("processedOutputMode").click();
        }
    });

    await check("Manual root entry grants permission only after committing the selection", async () => {
        const input = $("rootFolder");
        const original = {
            value: input.value,
            source: input.dataset.rootSource,
            dirty: input.dataset.rootDirty
        };

        // Obtain the existing isolated directory through the fixture
        // picker, then remove its permanent permission before testing.
        const selection = await window.copyTerminal.addPermanentAllowedRoot();

        assert(selection.ok, selection.error);

        const destination = selection.permanent.find(root =>
            root.endsWith("permanent-root-fixture"));

        assert(destination, "Manual selection fixture is unavailable");

        await window.copyTerminal.removeAllowedRoot("permanent", destination);
        await window.copyTerminal.removeAllowedRoot("temporary", destination);

        function edit(directory) {
            input.value = directory;
            input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }

        function pressEnter() {
            input.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Enter", bubbles: true, cancelable: true
            }));
        }

        async function grants() {
            const result = await window.copyTerminal.loadAllowedRoots();

            assert(result.ok, result.error);

            return result.temporary;
        }

        try {
            edit(destination);

            equal(input.dataset.rootDirty, "true", "Manual edit was not tracked");

            assert(!(await grants()).includes(destination),
                "Typing granted permission before committing the selection");

            pressEnter();

            await until(() => input.dataset.rootDirty === "false" && !input.readOnly,
                "Enter did not commit the manual root");

            equal(input.value, destination, "Committed root is incorrect");

            assert((await grants()).includes(destination),
                "Enter did not create temporary permission");

            await window.copyTerminal.removeAllowedRoot("temporary", destination);

            // An unchanged field must not recreate a revoked grant.
            pressEnter();
            input.dispatchEvent(new Event("change", { bubbles: true }));

            await sleep(100);

            assert(!(await grants()).includes(destination),
                "Unchanged root recreated revoked permission");

            // Explicitly editing and committing the same path again
            // constitutes a new manual selection.
            edit(destination);
            input.dispatchEvent(new Event("change", { bubbles: true }));

            await until(() => input.dataset.rootDirty === "false" && !input.readOnly,
                "Change event did not commit the manually selected root");

            assert((await grants()).includes(destination),
                "Change event did not grant temporary permission");

            const before = JSON.stringify(await grants());

            edit(destination + "\\nonexistent-root-for-verification");
            pressEnter();

            await until(() => !input.readOnly,
                "Invalid root selection did not settle");

            equal(input.dataset.rootDirty, "true",
                "Invalid selection was incorrectly marked as saved");

            equal(JSON.stringify(await grants()), before,
                "Invalid root selection changed authorization");
        } finally {
            await window.copyTerminal.removeAllowedRoot("temporary", destination);

            input.value = original.value;

            for (const [key, previous] of [
                ["rootSource", original.source], ["rootDirty", original.dirty]
            ]) {
                if (previous === undefined) delete input.dataset[key];
                else input.dataset[key] = previous;
            }

            input.dispatchEvent(new Event("copyterminal-root-changed"));
        }
    });

    await check("History retains root transitions without changing the current application root", async () => {
        const first = "C:\\Example\\Initial root";
        const second = "D:\\Example\\Second root";
        const third = "E:\\Example\\Final root";

        const source = [
            "@agent-start",
            "~~:section title=Root-transitions",
            `~~:switch-root "${second}"`,
            `~~:switch-root "${third}"`,
            '~~:switch-root "C:\\Unauthorized"',
            "@agent-end"
        ].join("\n");

        const parsed = await window.copyTerminal.parseAgentInput(source);

        assert(parsed.ok, parsed.error);

        const invocations = [...AgentExecutionIdentity.enumerate(parsed.modules)];
        const section = invocations.find(item => item.kind === "section");
        const tools = invocations.filter(item => item.kind === "tool");

        equal(tools.length, 3, "Incorrect root History fixture");

        const visibleRoot = $("rootFolder").value;
        const permissionState = await window.copyTerminal.loadAllowedRoots();

        const id = RunHistory.start({
            mode: "agent",
            input: parsed.modules,
            effectiveSource: source,
            inputSource: { prefix: "", raw: source, suffix: "" },
            cwd: first
        });

        RunHistory.handleEvent({
            event: "section-start", sectionId: section.id
        });

        function startTool(tool) {
            RunHistory.handleEvent({
                event: "tool-start", sectionId: section.id, toolId: tool.id
            });
        }

        function endTool(tool, status) {
            RunHistory.handleEvent({
                event: "tool-end", sectionId: section.id, toolId: tool.id, status
            });
        }

        function transition(tool, previousRoot, root) {
            RunHistory.handleEvent({
                event: "root-changed", sectionId: section.id,
                toolId: tool.id, previousRoot, root
            });
        }

        startTool(tools[0]);
        transition(tools[1], first, third); // Not the active tool.
        transition(tools[0], first, second);
        transition(tools[0], first, second); // Duplicate event.
        endTool(tools[0], "done");

        startTool(tools[1]);
        transition(tools[1], first, third); // Incorrect previous root.
        transition(tools[1], second, third);
        endTool(tools[1], "done");

        startTool(tools[2]);
        endTool(tools[2], "failed");

        RunHistory.handleEvent({
            event: "section-end", sectionId: section.id, status: "failed"
        });

        RunHistory.finish({ code: 1, signal: null });

        const entry = document.querySelector(`[data-history-id="${id}"]`);

        assert(entry, "Root transition History entry missing");

        const summary = entry.querySelector(".history-root-summary");
        const transitions = [...entry.querySelectorAll(".history-root-transition")];

        assert(summary, "Root summary missing");

        equal(summary.textContent,
            `Initial root: ${first}\nFinal root: ${third}\nRoot switches: 2`,
            "History root summary is incorrect");

        equal(transitions.length, 2,
            "History accepted duplicate, unrelated or failed root transitions");

        equal(transitions[0].textContent, `From: ${first}\nTo: ${second}`,
            "First root transition is incorrect");

        equal(transitions[1].textContent, `From: ${second}\nTo: ${third}`,
            "Second root transition is incorrect");

        equal($("rootFolder").value, visibleRoot,
            "History events changed the active application root");

        entry.querySelector(".history-load").click();

        await until(() => combined("agentRawInput") === source,
            "Root transition History source could not be restored");

        equal($("rootFolder").value, visibleRoot,
            "Loading History silently changed the application root");

        equal(JSON.stringify(await window.copyTerminal.loadAllowedRoots()),
            JSON.stringify(permissionState),
            "Loading History changed authorization state");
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
            backgroundThrottling: false,
            disableDialogs: true
        }
    });

    const scenarioPrefix = "WORKSPACE_TEST_SCENARIO ";
    const dialogPrefix = "WORKSPACE_UNEXPECTED_DIALOG ";

    window.webContents.on("console-message", event => {
        const message = event.message;
        if (typeof message !== "string") return;

        if (message.startsWith(scenarioPrefix)) {
            fs.writeSync(1, `START: ${message.slice(scenarioPrefix.length)}\n`);
        } else if (message.startsWith(dialogPrefix)) {
            fs.writeSync(2, `${message}\n`);
            app.exit(1);
        }
    });

    async function installDialogGuard() {
        await window.webContents.executeJavaScript(`
            (() => {
                window.__workspaceTestScenario = "Workspace setup";

                function unexpected(kind, message) {
                    const error = new Error("Unexpected test dialog: " + kind + ": " + String(message));
                    console.error(${JSON.stringify(dialogPrefix)} + JSON.stringify({
                        scenario: window.__workspaceTestScenario, kind,
                        message: String(message), stack: error.stack
                    }));
                    throw error;
                }

                window.confirm = message => unexpected("confirm", message);
                window.alert = message => unexpected("alert", message);
                window.prompt = message => unexpected("prompt", message);
            })()
        `);
    }

    try {
        await window.loadFile(path.join(__dirname, "../../ui/index.html"));
        await installDialogGuard();

        const data = {
            shellPrefix, shellRaw, shellSuffix,
            agentPrefix, agentBody, agentSuffix
        };

        const results = await window.webContents.executeJavaScript(
            `(${verifyWorkspace.toString()})(${JSON.stringify(data)})`
        );

        // Validate the actual IPC requests, not only the visible UI.
        assert.equal(clipboard.length, 0);
        assert.equal(runs.length, 10,
            "Expected five original requests and exactly three additional Shell executions");

        assert.equal(runs[0].mode, "shell");
        assert.equal(runs[0].input, shellPrefix + "\n" + shellRaw + shellSuffix);

        const malformed = agentPrefix + "\n" + agentBody + "\n" + agentSuffix + "invalid";
        const corrected = agentPrefix + "\n" + agentBody + "\n" + agentSuffix;
        const edited = corrected.replace("~~:echo hello", "~~:echo hello edited");

        assert.ok(parsedSources.includes(malformed));
        assert.ok(parsedSources.includes(corrected));
        assert.equal(parsedSourceAtRun[1], edited,
            "Agent execution did not use the expected parsed source");

        assert.equal(runs[1].mode, "agent");
        assert.equal(runs[1].input, edited,
            "Agent execution must receive the exact original source");

        const gridSource = corrected.replace("~~:echo hello", "~~:echo grid execution");

        for (let index = 2; index < 5; index++) {
            assert.equal(runs[index].mode, "agent");
            assert.equal(runs[index].input, gridSource, `Input view ${index - 2} changed execution source`);
            assert.equal(parsedSourceAtRun[index], gridSource, "Execution did not validate the exact source");
        }

        const delayedDiagnosticIndex = diagnosticRequests.findIndex(request =>
            request.mode === "shell" && request.source === "DIAGNOSTIC_TEST_INVALID_SLOW");

        assert.ok(delayedDiagnosticIndex >= 0,
            "The stale-response test never dispatched its delayed Shell validation");

        assert.ok(diagnosticRequests.slice(delayedDiagnosticIndex + 1).some(request =>
            request.mode === "agent" && request.source === [
                "@agent-start",
                "~~:echo latest diagnostic snapshot",
                "@agent-end"
            ].join("\n")),
            "The newest Agent source was not validated after the delayed Shell request");

        const duplicateShellSource = "Write-Output 'duplicate-shell-verification'";

        assert.equal(runs[5].mode, "shell");
        assert.equal(runs[5].input, duplicateShellSource);
        assert.equal(runs[5].cwd, "C:/DuplicateA");

        assert.equal(runs[6].mode, "shell");
        assert.equal(runs[6].input, duplicateShellSource);
        assert.equal(runs[6].cwd, "C:/DuplicateB");

        assert.equal(runs[7].mode, "shell");
        assert.equal(runs[7].input, duplicateShellSource + " ");
        assert.equal(runs[7].cwd, "C:/DuplicateB");

        assert.equal(runs[8].mode, "agent");
        assert.equal(runs[9].mode, "agent");

        assert.equal(runs[8].input, [
            "@agent-start",
            "~~:echo output-highlight-verification",
            "@agent-end"
        ].join("\n"));

        assert.equal(runs[9].input, [
            "@agent-start",
            "~~:echo output-large-verification",
            "@agent-end"
        ].join("\n"));

        const expectedCommon = "USER PREFIX\r\n"
            + "========== RUN OUTPUT ==========\r\n"
            + '2026.11.29 03:35:10.123 ~~:read path="example.js"\r\n'
            + "/* First line\r\nSecond line */\r\nconst answer = 42;\r\n"
            + "Ordinary output 😀\r\n[Tool error] Literal example\r\n"
            + Array.from({ length: 60 }, (_, index) =>
                `Ordinary line ${index}\r\n`).join("")
            + "\x1b[32mGreen output\x1b[0m\r\n"
            + " M example.js\r\nA  added.js\r\n D removed.js\r\n";

        const expectedEnd = "[exec exit 0]\r\n"
            + "[Tool error] Simulated failure detail\r\n"
            + "USER SUFFIX\r\n";

        const expectedProcessed = expectedCommon
            + "[BLANK_LINES count=8]\r\n" + expectedEnd;

        const expectedRaw = expectedCommon
            + "\r\n".repeat(8) + expectedEnd;

        assert.equal(copiedOutput.length, 4);

        assert.equal(copiedOutput[0], expectedProcessed);
        assert.equal(copiedOutput[1], expectedRaw);

        const expectedLarge = "========== RUN OUTPUT ==========\r\n"
            + ("x".repeat(100) + "\r\n").repeat(2500)
            + "[exec exit 0]\r\n";

        assert.ok(copiedOutput[2] === expectedLarge,
            "Large Raw clipboard output was not preserved exactly");

        assert.equal(copiedOutput[3],
            "========== RUN OUTPUT ==========\r\n…\r\n[exec exit 0]\r\n");

        results.push("Output clipboard IPC preserves complete physical source text");
        assert.ok(runs.length > 0 && runs.every(run => run.nativeInteraction === true),
            "Ordinary workspace executions must enable automatic interaction");

        results.push("IPC payloads preserve exact source and enable automatic interaction; invalid input never starts a run");

        const expectedSettings = {
            shareInputFragments: true,
            shareOutputFragments: true,
            focusDimming: 63,
            focusGrayscale: 72,
            replaceSameSyntax: 160,
            replaceDiffSyntax: "diff",
            replaceDiffHighlight: "underline",
            replaceDiffWhitespace: "hidden",
            replaceDiffContrast: 83
        };

        assert.deepEqual(createSettingsConfig(settingsFile).load(), expectedSettings);

        await window.loadFile(path.join(__dirname, "../../ui/index.html"));
        await installDialogGuard();

        const restored = await window.webContents.executeJavaScript(`
            (async () => {
                const $ = id => document.getElementById(id);
                const start = performance.now();

                while ($("menuSettingsStatus").dataset.state === "loading") {
                    if (performance.now() - start > 4000) throw new Error("Settings restore timed out");
                    await new Promise(resolve => setTimeout(resolve, 20));
                }

                if ($("menuSettingsStatus").dataset.state !== "success") {
                    throw new Error($("menuSettingsStatus").textContent);
                }

                const radio = name => document.querySelector('input[name="' + name + '"]:checked').value;

                return {
                    shareInputFragments: $("shareInputFragments").checked,
                    shareOutputFragments: $("shareOutputFragments").checked,
                    focusDimming: $("focusDimming").valueAsNumber,
                    focusGrayscale: $("focusGrayscale").valueAsNumber,
                    replaceSameSyntax: $("replaceSameSyntax").valueAsNumber,
                    replaceDiffSyntax: radio("replaceDiffSyntax"),
                    replaceDiffHighlight: radio("replaceDiffHighlight"),
                    replaceDiffWhitespace: radio("replaceDiffWhitespace"),
                    replaceDiffContrast: $("replaceDiffContrast").valueAsNumber
                };
            })()
        `);

        assert.deepEqual(restored, expectedSettings);

        results.push("all Menu preferences restore from disk after renderer recreation");

        for (const result of results) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { verifyExtensionManagementWorkspace } = require("./extension-management-workspace");
        const managementResults = await window.webContents.executeJavaScript(
            `(${verifyExtensionManagementWorkspace.toString()})()`
        );

        const { verifyGuidePromptWorkspace } = require("./guide-prompt-workspace");
        const guideRunCount = runs.length;
        const guideHotfixCount = hotfixRequests.length;
        const guideOutputCount = copiedOutput.length;

        const guideResults = await window.webContents.executeJavaScript(
            `(${verifyGuidePromptWorkspace.toString()})()`
        );

        assert.equal(runs.length, guideRunCount);
        assert.equal(hotfixRequests.length, guideHotfixCount);
        assert.equal(copiedOutput.length, guideOutputCount);
        assert.equal(guideCopies.length, 2);
        assert.equal(guideCopies[0], guideCopies[1]);
        assert.match(guideCopies[0], /app-version: workspace-test/);

        results.push(...managementResults, ...guideResults);
        for (const result of [...managementResults, ...guideResults]) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }
        const { verifyFileClipboardWorkspace } = require("./file-clipboard-workspace");

        const clipboardResults = await window.webContents.executeJavaScript(
            `(${verifyFileClipboardWorkspace.toString()})()`
        );

        assert.deepEqual(copiedFiles, [
            "clipboard-test-first",
            "clipboard-test-second",
            "clipboard-test-failure",
            "clipboard-test-first"
        ]);

        assert.deepEqual(revealedFiles, [
            "clipboard-test-first",
            "clipboard-test-failure",
            "clipboard-test-first"
        ]);

        results.push(...clipboardResults);

        for (const result of clipboardResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { verifyHotfixWorkspace } = require("./hotfix-workspace");

        const ordinaryRunCount = runs.length;

        const hotfixResults = await window.webContents.executeJavaScript(
            `(${verifyHotfixWorkspace.toString()})()`
        );

        assert.equal(runs.length, ordinaryRunCount,
            "Hotfix initiated an ordinary Shell or Agent execution");

        assert.equal(hotfixRequests.length, 9,
            "Unexpected number of Hotfix executions");

        assert.match(hotfixRequests[4].input, /~~:exec Write-Output forbidden/);
        assert.match(hotfixRequests[5].input, /~~:read path="agent-input"/);
        assert.match(hotfixRequests[6].input, /publication-window-changed/);
        assert.match(hotfixRequests[7].input, /publication-window-restored/);
        assert.match(hotfixRequests[8].input, /regex=true/);

        assert.equal(hotfixRequests[6].agentSource, hotfixRequests[7].agentSource,
            "Concurrent modification fixtures did not start with the same exact target");

        assert.equal(hotfix.isActive(), false,
            "Hotfix worker remained active after browser verification");

        const initialTarget = "@agent-start\r\n~~:echo old\n~~:echo keep\r\n@agent-end";

        assert.equal(hotfixRequests[0].agentSource, initialTarget,
            "Hotfix IPC changed original Agent source");

        assert.equal(hotfixRequests[0].input, hotfixRequests[2].input,
            "Repeated instructions changed before IPC");

        assert.notEqual(hotfixRequests[0].agentSource, hotfixRequests[2].agentSource,
            "Different Agent targets were not preserved");

        assert.equal(hotfixRequests[3].agentSource,
            "@agent-start\n~~:echo original\n@agent-end",
            "Hotfix did not receive complete effective Agent source");

        results.push(...hotfixResults);

        for (const result of hotfixResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { verifyHotfixClipboardWorkspace } = require("./hotfix-clipboard-workspace");

        const clipboardAgent = "@agent-start\r\n~~:echo clipboard original\n@agent-end\r\n \r\n";
        const clipboardCorrection = "@hotfix-start\r\n~~:read path=\"agent-input\"\n@hotfix-end\r";
        const standaloneCorrection = "@hotfix-start\n~~:echo standalone clipboard\n@hotfix-end";
        const combinedClipboard = clipboardAgent + clipboardCorrection;

        const clipboardData = {
            agent: clipboardAgent,
            correction: clipboardCorrection,
            standalone: standaloneCorrection,
            combined: combinedClipboard
        };

        clipboard.push(
            combinedClipboard,
            standaloneCorrection,
            standaloneCorrection,
            combinedClipboard + "\nunexpected trailing source",
            combinedClipboard
        );

        const extractionResults = await window.webContents.executeJavaScript(
            `(${verifyHotfixClipboardWorkspace.toString()})(${JSON.stringify(clipboardData)})`
        );

        assert.equal(clipboard.length, 0,
            "Not all clipboard extraction fixtures were consumed");

        assert.equal(runs.length, ordinaryRunCount,
            "Clipboard extraction initiated an ordinary execution");

        assert.equal(hotfixRequests.length, 9,
            "Clipboard extraction automatically initiated a Hotfix");

        results.push(...extractionResults);

        for (const result of extractionResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { verifyHotfixRenderedWorkspace } = require("./hotfix-rendered-workspace");

        const renderedResults = await window.webContents.executeJavaScript(
            `(${verifyHotfixRenderedWorkspace.toString()})()`
        );

        assert.equal(runs.length, ordinaryRunCount,
            "Rendered Hotfix initiated an ordinary execution");

        assert.equal(hotfixRequests.length, 20,
            "Unexpected rendered Hotfix execution count");

        assert.match(hotfixRequests[15].input, /HOTFIX_DELAY_VALIDATION validation deadline/);
        assert.match(hotfixRequests[16].input, /publication-window-stop-reject/);
        assert.match(hotfixRequests[17].input, /publication-window-stop-throw/);

        assert.deepEqual(hotfixStopFailures, ["reject", "throw"],
            "Both settled-worker Stop failure paths must be exercised");

        assert.equal(hotfixRequests[18].input, hotfixRequests[19].input,
            "Approved duplicate did not execute identical instructions");

        assert.equal(hotfixRequests[18].agentSource, hotfixRequests[19].agentSource,
            "Approved duplicate did not retain the exact original target");

        assert.match(hotfixRequests[13].input, /HOTFIX_DELAY_VALIDATION cancel finalization/);
        assert.match(hotfixRequests[14].input, /HOTFIX_DELAY_VALIDATION stale finalization/);

        for (const label of ["cancel finalization", "stale finalization", "validation deadline"]) {
            const proposed = `@agent-start\r\n~~:echo HOTFIX_DELAY_VALIDATION ${label}\n@agent-end`;

            assert.ok(diagnosticRequests.some(request =>
                request.mode === "agent" && request.source === proposed),
                `Missing exact proposal validation request: ${label}`);
        }

        assert.match(hotfixRequests[11].input, /@agent-end-broken/);

        assert.equal(hotfixRequests[11].agentSource,
            "@agent-start\r\n~~:echo partial original\n@agent-end");

        assert.ok(hotfixRequests[12].agentSource.endsWith("@~~:" + "invalid"),
            "Invalidation repair did not receive the original invalidated document");

        assert.match(hotfixRequests[9].input, /~~:echo tools edited/);
        assert.doesNotMatch(hotfixRequests[9].input, /~~:echo tools initial/);

        assert.match(hotfixRequests[10].input, /~~:echo grid edited/);
        assert.doesNotMatch(hotfixRequests[10].input, /~~:echo grid initial/);

        assert.equal(hotfixRequests[9].agentSource,
            "@agent-start\r\n~~:echo tools original\n@agent-end");

        assert.equal(hotfixRequests[10].agentSource,
            "@agent-start\r\n~~:echo grid original\n@agent-end");

        assert.equal(hotfix.isActive(), false,
            "Rendered Hotfix left an active execution");

        results.push(...renderedResults);

        for (const result of renderedResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const findResults = await require("./workspace-find-workspace")(window);

        results.push(...findResults);

        for (const result of findResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const findStreamingResults = await require("./workspace-find-streaming-workspace")(
            window, () => workspaceFindStream
        );

        results.push(...findStreamingResults);

        for (const result of findStreamingResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const monitorResults = await require("./execution-monitor-workspace")(
            window, () => executionMonitorStream
        );

        results.push(...monitorResults);

        for (const result of monitorResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { prepareDynamicToolFixtures, verifyDynamicToolEdits, verifyDynamicAdditionalEdits } = require("./dynamic-tool-fixtures");
        const { verifyDynamicToolWorkspace } = require("./dynamic-tool-workspace");
        const { verifyDynamicHelpWorkspace } = require("./dynamic-help-workspace");

        const dynamicFixtures = prepareDynamicToolFixtures();
        const dynamicRunCount = runs.length;
        const dynamicHotfixCount = hotfixRequests.length;

        async function executeDynamicAcceptance(label, helper) {
            fs.writeSync(1, `START: ${label}\n`);

            const response = await window.webContents.executeJavaScript(`
                (async () => {
                    try {
                        const value = await (${helper.toString()})(${JSON.stringify(dynamicFixtures)});

                        return { ok: true, value };
                    } catch (error) {
                        return {
                            ok: false,
                            name: String(error?.name ?? "Error"),
                            message: String(error?.message ?? error),
                            stack: String(error?.stack ?? error)
                        };
                    }
                })()
            `);

            assert.equal(response?.ok, true,
                `${label} failed in renderer:\n${response?.stack ?? response?.message ?? "Missing renderer response."}`);

            fs.writeSync(1, `RENDERER PASSED: ${label}\n`);

            return response.value;
        }

        const dynamicAcceptance = await executeDynamicAcceptance(
            "Dynamic tool editor acceptance", verifyDynamicToolWorkspace
        );

        verifyDynamicToolEdits(dynamicFixtures, dynamicAcceptance.returnedEdits);

        fs.writeSync(1, "PASS: Dynamic editor output reparses against the authoritative schema\n");

        const dynamicHelpAcceptance = await executeDynamicAcceptance(
            "Dynamic Help and payload acceptance", verifyDynamicHelpWorkspace
        );

        assert.deepEqual(dynamicHelpAcceptance.payloadEdits.map(edit => edit.name), [
            "mixed endings with initial CRLF",
            "LF-only source"
        ]);

        const expectedPayloadLines = [
            "new first line",
            "`".repeat(3),
            "literal fence inside payload",
            "世界"
        ];

        for (const [index, edit] of dynamicHelpAcceptance.payloadEdits.entries()) {
            const expectedPayload = expectedPayloadLines.join(index === 0 ? "\r\n" : "\n");

            assert.equal(edit.expectedPayload, expectedPayload,
                `Unexpected payload expectation: ${edit.name}`);

            verifyDynamicAdditionalEdits(edit.payloadSource,
                dynamicHelpAcceptance.helpSource, expectedPayload);

            fs.writeSync(1, `PASS: Dynamic Help and payload output reparse successfully (${edit.name})\n`);
        }

        assert.equal(runs.length, dynamicRunCount, "Dynamic editor acceptance unexpectedly executed an Agent run.");
        assert.equal(hotfixRequests.length, dynamicHotfixCount, "Dynamic editor acceptance unexpectedly executed Hotfix.");

        const dynamicResults = [...dynamicAcceptance.results, ...dynamicHelpAcceptance.results];

        assert.equal(dynamicResults.length, 7);

        results.push(...dynamicResults);

        for (const result of dynamicResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { verifyDynamicHistoryWorkspace } = require("./dynamic-history-workspace");
        const historyParseStart = parsedSources.length;
        const historyRunStart = runs.length;
        const historyHotfixStart = hotfixRequests.length;

        const dynamicHistoryResults = await executeDynamicAcceptance(
            "Dynamic History restoration acceptance", verifyDynamicHistoryWorkspace
        );

        assert.equal(dynamicHistoryResults.length, 2);

        assert.ok(parsedSources.slice(historyParseStart)
            .filter(source => source === dynamicFixtures.source).length >= 2,
        "Restored History invocations were not revalidated by the current parser.");

        assert.equal(runs.length, historyRunStart,
            "Historical metadata bypassed current registry validation.");

        assert.equal(hotfixRequests.length, historyHotfixStart,
            "Historical acceptance unexpectedly executed Hotfix.");

        results.push(...dynamicHistoryResults);

        for (const result of dynamicHistoryResults) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        const { createApplicationExtensionManagement } = require("../../extensions/application-management");
        const { definition: menuToolDefinition } = require("./dynamic-tool-fixtures");
        const { verifyDynamicToolMenuWorkspace } = require("./dynamic-tool-menu-workspace");
        const menuPath = require("node:path");
        const menuTemporary = fs.mkdtempSync(menuPath.join(require("node:os").tmpdir(), "copyterminal-menu-acceptance-"));

        try {
            const root = fs.realpathSync.native(menuTemporary);
            const tools = menuPath.join(root, "tools");
            const data = menuPath.join(root, "data");

            for (const id of ["menu-example-tool", "menu-broken-tool"]) {
                const directory = menuPath.join(tools, id);

                fs.mkdirSync(directory, { recursive: true });

                fs.writeFileSync(menuPath.join(directory, "extension.json"), JSON.stringify({
                    version: 1, kind: "tools", id, definition: menuToolDefinition()
                }));

                fs.writeFileSync(menuPath.join(directory, "help.md"), "# Menu acceptance fixture\n");

                if (id === "menu-example-tool") {
                    fs.writeFileSync(menuPath.join(directory, "index.cjs"),
                        'throw new Error("Menu acceptance must never execute this implementation.");');
                }
            }

            const confirmations = [];
            const reviewCopies = [];
            const runCount = runs.length;
            const hotfixCount = hotfixRequests.length;

            const management = createApplicationExtensionManagement({
                sharedDataDirectory: data,
                ipcMain,
                authorizeSender(event) {
                    if (event.sender !== window.webContents
                        || event.senderFrame !== window.webContents.mainFrame) {
                        throw new Error("Unexpected Menu acceptance sender.");
                    }

                    return { window, frame: event.senderFrame };
                },
                assertIdle() {
                    assert.equal(runs.length, runCount);
                    assert.equal(hotfixRequests.length, hotfixCount);
                },
                async showOpenDialog() {
                    assert.fail("Menu trust acceptance unexpectedly opened a folder picker.");
                },
                async showMessageBox(owner, options) {
                    assert.equal(owner, window);
                    assert.equal(options.defaultId, 0);
                    assert.equal(options.cancelId, 0);

                    confirmations.push(options);

                    // Exercise the real asynchronous IPC boundary without
                    // requiring a human to interact with a test dialog.
                    await new Promise(resolve => setTimeout(resolve, 100));

                    assert.ok(confirmations.length <= 2);

                    return { response: confirmations.length === 1 ? 0 : 1 };
                },
                async copyText(text) {
                    reviewCopies.push(text);

                    return { ok: true };
                }
            });

            management.config.save({ tools });

            const explicitReviewCopies = [];

            // Earlier workspace clipboard scenarios have already settled.
            // Capture explicit dialog copies through the real preload bridge.
            ipcMain.removeHandler("copy-text");
            ipcMain.handle("copy-text", (event, text) => {
                assert.equal(event.sender, window.webContents);
                assert.equal(typeof text, "string");

                explicitReviewCopies.push(text);

                return { ok: true };
            });

            const menuResults = await executeDynamicAcceptance(
                "Dynamic tool Menu acceptance", verifyDynamicToolMenuWorkspace
            );

            assert.equal(menuResults.length, 4);
            assert.equal(confirmations.length, 2);
            assert.equal(reviewCopies.length, 3);
            assert.deepEqual(explicitReviewCopies, reviewCopies);

            assert.match(reviewCopies[0], /CopyTerminal tool repair and security review/);
            assert.match(reviewCopies[0], /Approval eligibility: none/);
            assert.match(reviewCopies[1], /CopyTerminal tool security and improvement review/);
            assert.match(reviewCopies[2], /CopyTerminal tool improvement review/);

            const fingerprint = /Bundle SHA-256: ([0-9a-f]{64})/.exec(reviewCopies[1])?.[1];

            assert.ok(fingerprint);
            assert.ok(reviewCopies[2].includes(fingerprint));
            assert.ok(confirmations.every(options => options.detail.includes(fingerprint)));

            const record = management.store.get("menu-example-tool");

            assert.equal(record.state, "disabled");
            assert.equal(record.fingerprint, null);
            assert.equal(management.store.get("menu-broken-tool"), null);
            assert.equal(management.isBusy(), false);

            assert.equal(runs.length, runCount);
            assert.equal(hotfixRequests.length, hotfixCount);

            results.push(...menuResults);

            for (const result of menuResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }

            const { verifyDefaultRestorationWorkspace } = require("./default-restoration-workspace");
            const restorationRoot = management.config.save({ skills: null }).roots.skills;

            for (const id of ["tool-creation", "extension-authoring"]) {
                assert.equal(fs.existsSync(menuPath.join(restorationRoot, id)), false);
            }

            const restorationResults = await executeDynamicAcceptance(
                "Default extension restoration acceptance", verifyDefaultRestorationWorkspace
            );

            assert.equal(restorationResults.length, 1);

            for (const id of ["tool-creation", "extension-authoring"]) {
                const installed = menuPath.join(restorationRoot, id);
                const shipped = menuPath.resolve(__dirname, "../../bundled-extensions/skills", id);

                for (const file of ["extension.json", "LOD0.md", "LOD1.md", "LOD2.md"]) {
                    assert.deepEqual(fs.readFileSync(menuPath.join(installed, file)),
                        fs.readFileSync(menuPath.join(shipped, file)));
                }
            }

            assert.equal(confirmations.length, 2);
            assert.equal(management.isBusy(), false);
            assert.equal(runs.length, runCount);
            assert.equal(hotfixRequests.length, hotfixCount);

            results.push(...restorationResults);
            for (const result of restorationResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }

            // The earlier Menu fixture deliberately does not execute
            // extensions. Replace its handlers for a separate acceptance
            // scenario using the real authorized Agent registry.
            for (const channel of [
                "extensions:load", "extensions:choose-root",
                "extensions:reset-root", "extensions:create-root",
                "extensions:review-tool", "extensions:enable-tool",
                "extensions:disable-tool", "extensions:set-reminder-policy",
                "extensions:restore-defaults",
                "agent:parse",
                "agent:prepare", "diagnostics:agent", "terminal:start"
            ]) {
                ipcMain.removeHandler(channel);
            }

            const { createAuthorizedAgentRegistry } = require("../../extensions/authorized-agent");
            const { createLiveAgentRegistry } = require("../../extensions/live-agent");
            const { registerAgentRegistryIpc } = require("../../extensions/agent-registry-ipc");
            const { verifyLiveAgentWorkspace } = require("./live-agent-workspace");

            const liveTools = menuPath.join(root, "live-tools");
            const liveData = menuPath.join(root, "live-data");
            const liveDirectory = menuPath.join(liveTools, "live-example-tool");
            const marker = menuPath.join(root, "live-worker-marker.txt");

            fs.mkdirSync(liveDirectory, { recursive: true });

            fs.writeFileSync(menuPath.join(liveDirectory, "extension.json"), JSON.stringify({
                version: 1, kind: "tools", id: "live-example-tool", definition: menuToolDefinition()
            }));
            fs.writeFileSync(menuPath.join(liveDirectory, "help.md"), "# Live registry acceptance fixture\n");
            fs.writeFileSync(menuPath.join(liveDirectory, "index.cjs"), [
                'const fs = require("node:fs");',
                `fs.appendFileSync(${JSON.stringify(marker)}, "launched\\n");`,
                'module.exports = ({ args, payload }) => ({',
                '    ok: true, output: "LIVE_EXECUTION:" + args.message + ":" + args.count + ":" + payload',
                '});'
            ].join("\n"));

            let executingLive = false;
            let liveConfirmations = 0;
            let liveRuns = 0;

            function authorizeLiveSender(event) {
                assert.equal(event.sender, window.webContents);
                assert.equal(event.senderFrame, window.webContents.mainFrame);

                return { window, frame: event.senderFrame };
            }

            function assertLiveIdle() {
                if (executingLive) throw new Error("Live acceptance worker is running.");
            }

            const liveManagement = createApplicationExtensionManagement({
                sharedDataDirectory: liveData,
                ipcMain,
                authorizeSender: authorizeLiveSender,
                assertIdle: assertLiveIdle,
                async showOpenDialog() {
                    assert.fail("Unexpected live acceptance folder picker.");
                },
                async showMessageBox(owner, options) {
                    assert.equal(owner, window);
                    assert.equal(options.defaultId, 0);
                    assert.equal(options.cancelId, 0);

                    liveConfirmations++;

                    return { response: 1 };
                },
                async copyText() {
                    return { ok: true };
                },
                onRegistryChanged() {
                    live.invalidate();
                    window.webContents.send("agent:registry-changed");
                }
            });

            liveManagement.config.save({ tools: liveTools });

            const live = createLiveAgentRegistry({
                registry: createAuthorizedAgentRegistry(liveManagement)
            });

            function assertCanPrepareLive() {
                assertLiveIdle();

                if (liveManagement.isBusy()) {
                    throw new Error("Live extension management is in progress.");
                }
            }

            const registryIpc = registerAgentRegistryIpc(ipcMain, {
                live,
                authorizeSender: authorizeLiveSender,
                assertCanPrepare: assertCanPrepareLive
            });

            ipcMain.handle("terminal:start", async (event, request) => {
                let prepared;

                try {
                    prepared = registryIpc.consume(event, request);
                } catch (error) {
                    return { ok: false, error: error.message, code: error.code };
                }

                executingLive = true;

                try {
                    assert.equal(request.cwd, liveTools);
                    assert.equal(request.mode, "agent");

                    const output = [];
                    let settle;
                    const completed = new Promise(resolve => { settle = resolve; });

                    const started = prepared.snapshot.service.run({
                        input: request.input,
                        cwd: request.cwd,
                        extensionConfig: liveManagement.config,
                        onOutput(value) {
                            output.push(String(value ?? ""));
                        },
                        onExit: settle
                    });

                    if (started?.ok !== true) return started;

                    liveRuns++;

                    const exit = await completed;

                    return { ok: true, exit, output: output.join("") };
                } finally {
                    executingLive = false;
                }
            });

            const liveResults = await executeDynamicAcceptance(
                "Live authorized Agent registry acceptance", verifyLiveAgentWorkspace
            );

            assert.equal(liveResults.length, 3);
            assert.equal(liveConfirmations, 1);
            assert.equal(liveRuns, 1);
            assert.equal(fs.readFileSync(marker, "utf8"), "launched\n");
            assert.equal(liveManagement.store.get("live-example-tool").state, "disabled");
            assert.equal(liveManagement.store.get("live-example-tool").fingerprint, null);
            assert.equal(liveManagement.isBusy(), false);
            assert.equal(executingLive, false);
            assert.equal(runs.length, runCount);
            assert.equal(hotfixRequests.length, hotfixCount);

            results.push(...liveResults);

            for (const result of liveResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }

            const { runHistoricalAcceptance } = require("./historical-version-workspace");
            const historicalResults = await runHistoricalAcceptance({
                ipcMain, window, registryIpc, management: liveManagement,
                live, tools: liveTools, directory: liveDirectory, marker,
                setExecuting: value => { executingLive = value; },
                executeDynamicAcceptance
            });

            assert.equal(liveConfirmations, 3);
            assert.equal(executingLive, false);
            assert.equal(liveManagement.isBusy(), false);

            results.push(...historicalResults);

            for (const result of historicalResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }

            const { runSkillAttachmentAcceptance } = require("./skill-attachments-workspace");
            const skillResults = await runSkillAttachmentAcceptance({
                ipcMain, window, config: liveManagement.config,
                directory: root, executeDynamicAcceptance,
                assertIdle() {
                    if (executingLive || liveManagement.isBusy()) {
                        throw new Error("Acceptance application is busy.");
                    }
                }
            });

            results.push(...skillResults);

            const { runLateStopAcceptance } = require("./late-stop-workspace");
            const lateStopResults = await runLateStopAcceptance({
                ipcMain, window, registryIpc, executeDynamicAcceptance
            });

            results.push(...lateStopResults);

            for (const result of lateStopResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }

            for (const result of skillResults) {
                fs.writeSync(1, `PASS: ${result}\n`);
            }
        } finally {
            fs.rmSync(menuTemporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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