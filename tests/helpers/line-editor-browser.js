const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const profile = process.env.COPYTERMINAL_EDITOR_TEST_PROFILE;

if (!profile) {
    throw new Error("An isolated editor test profile is required.");
}

app.setPath("userData", profile);

async function verifyEditors() {
    const fixture = document.getElementById("fixture");
    const results = [];

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected, `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    // CSS serialization can round fractional scroll coordinates.
    // Permit only negligible subpixel differences.
    function equalCoordinate(actual, expected, message) {
        const tolerance = 0.01;

        assert(Number.isFinite(actual) && Number.isFinite(expected) &&
            Math.abs(actual - expected) <= tolerance,
            `${message}\nExpected: ${expected}\nActual: ${actual}\nTolerance: ${tolerance}px`);
    }

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    async function until(predicate, message, timeout = 4000) {
        const start = performance.now();

        while (!predicate()) {
            if (performance.now() - start > timeout) {
                throw new Error(message);
            }

            await sleep(20);
        }
    }

    function createEditor(options = {}, hidden = false) {
        const host = document.createElement("div");
        host.className = "fixture-host";
        host.hidden = hidden;

        const textarea = document.createElement("textarea");
        textarea.spellcheck = false;
        host.append(textarea);
        fixture.append(host);

        const wrapper = LineEditor.attach(textarea, options);

        return { host, textarea, wrapper };
    }

    function removeEditor(editor) {
        LineEditor.detach(editor.textarea);
        editor.host.remove();
    }

    function layerText(editor) {
        return editor.wrapper.querySelector(".line-editor-highlight-content")?.textContent;
    }

    function ready(editor) {
        return editor.wrapper.classList.contains("syntax-ready");
    }

    function edit(textarea, next, start, end, inputType = "insertText") {
        textarea.setSelectionRange(start, end);

        textarea.dispatchEvent(new InputEvent("beforeinput", {
            inputType,
            bubbles: true,
            cancelable: true
        }));

        textarea.setRangeText(next, start, end, "end");

        textarea.dispatchEvent(new InputEvent("input", {
            inputType,
            bubbles: true
        }));
    }

    async function check(name, operation) {
        await operation();
        results.push(name);
    }

    assert(window.Prism?.languages.powershell, "PowerShell grammar did not load.");
    assert(window.Prism?.languages.diff, "Diff grammar did not load.");
    assert(window.AgentHighlight, "Agent highlighting did not load.");
    assert(window.LineEditor, "Shared editor did not load.");
    assert(typeof window.require === "undefined", "Renderer Node integration must remain disabled.");

    await check("actual textarea normalization and exact stored source", async () => {
        const source = "first\r\nold\rthird\n";
        const editor = createEditor({ source, language: "powershell" });

        try {
            equal(editor.textarea.value, "first\nold\nthird\n", "Native textarea normalization");
            equal(LineEditor.getValue(editor.textarea), source, "Exact initial source");

            edit(editor.textarea, "updated", 6, 9);

            equal(LineEditor.getValue(editor.textarea), "first\r\nupdated\rthird\n", "Edited exact source");

            const replacement = "programmatic\r\nvalue\r";
            LineEditor.setValue(editor.textarea, replacement);

            equal(editor.textarea.value, "programmatic\nvalue\n", "Programmatic display");
            equal(LineEditor.getValue(editor.textarea), replacement, "Programmatic exact source");
        } finally {
            removeEditor(editor);
        }
    });

    await check("PowerShell tokens, native textarea and overlay geometry", async () => {
        const source = '$value = "Hello"\n# comment\nWrite-Output $value';
        const editor = createEditor({ source, language: "powershell" });

        try {
            await until(() => ready(editor), "PowerShell overlay did not become ready.");

            equal(layerText(editor), editor.textarea.value, "Overlay must match native text");
            assert(editor.wrapper.querySelector(".syntax-variable"), "Missing PowerShell variable token.");
            assert(editor.wrapper.querySelector(".syntax-comment"), "Missing PowerShell comment token.");
            assert(editor.wrapper.querySelector(".syntax-string"), "Missing PowerShell string token.");

            const overlay = editor.wrapper.querySelector(".line-editor-highlight");
            const mirror = editor.wrapper.querySelector(".line-editor-highlight-content");
            const nativeStyle = getComputedStyle(editor.textarea);
            const mirrorStyle = getComputedStyle(mirror);

            for (const property of ["fontFamily", "fontSize", "lineHeight", "paddingTop", "paddingLeft", "paddingRight", "tabSize"]) {
                equal(mirrorStyle[property], nativeStyle[property], `Mismatched editor metric: ${property}`);
            }

            const nativeRect = editor.textarea.getBoundingClientRect();
            const overlayRect = overlay.getBoundingClientRect();

            assert(Math.abs(nativeRect.left - overlayRect.left) < 1, "Overlay left edge is misaligned.");
            assert(Math.abs(nativeRect.top - overlayRect.top) < 1, "Overlay top edge is misaligned.");
            equal(overlay.getAttribute("aria-hidden"), "true", "Overlay accessibility");
            equal(getComputedStyle(overlay).pointerEvents, "none", "Overlay must not intercept input");
            equal(nativeStyle.color, "rgba(0, 0, 0, 0)", "Native text must be transparent while highlighting");
        } finally {
            removeEditor(editor);
        }
    });

    await check("mixed Agent and embedded language tokens", async () => {
        const fence = "`".repeat(3);

        const source = [
            "@agent-start",
            '~~:write path="settings.json"',
            fence,
            '{"enabled": true}',
            fence,
            "~~:git status --short",
            "@agent-end"
        ].join("\r\n");

        const editor = createEditor({ source, language: "agent" });

        try {
            await until(() => ready(editor), "Agent overlay did not become ready.");

            equal(layerText(editor), editor.textarea.value, "Agent overlay text");
            equal(LineEditor.getValue(editor.textarea), source, "Agent source unchanged");

            equal(editor.wrapper.querySelectorAll(".syntax-agent-boundary").length, 2, "Agent boundary count");
            equal(editor.wrapper.querySelectorAll(".syntax-agent-tool").length, 2, "Agent invocation count");
            assert(editor.wrapper.querySelector(".syntax-agent-argument"), "Missing Agent argument token.");
            assert(editor.wrapper.querySelector(".syntax-boolean"), "Missing JSON boolean token.");
            assert(editor.wrapper.querySelector(".syntax-parameter"), "Missing Git parameter token.");
        } finally {
            removeEditor(editor);
        }
    });

    await check("horizontal and vertical scrolling stay synchronized", async () => {
        const source = Array.from({ length: 40 }, (_, i) =>
            `$value${i} = "${"long text ".repeat(25)}"`).join("\n");

        const editor = createEditor({ source, language: "powershell" });

        try {
            await until(() => ready(editor), "Long editor overlay did not become ready.");

            editor.textarea.scrollTop = 105;
            editor.textarea.scrollLeft = 120;
            editor.textarea.dispatchEvent(new Event("scroll"));

            assert(editor.textarea.scrollTop > 0, "Vertical scrolling unavailable.");
            assert(editor.textarea.scrollLeft > 0, "Horizontal scrolling unavailable.");

            const mirror = editor.wrapper.querySelector(".line-editor-highlight-content");
            const gutter = editor.wrapper.querySelector(".line-editor-numbers");

            const mirrorTransform = new DOMMatrixReadOnly(getComputedStyle(mirror).transform);
            const gutterTransform = new DOMMatrixReadOnly(getComputedStyle(gutter).transform);

            equalCoordinate(mirrorTransform.m41, -editor.textarea.scrollLeft, "Horizontal mirror offset");
            equalCoordinate(mirrorTransform.m42, -editor.textarea.scrollTop, "Vertical mirror offset");
            equalCoordinate(gutterTransform.m42, -editor.textarea.scrollTop, "Gutter offset");

            editor.host.style.width = "300px";
            editor.host.style.height = "100px";

            await sleep(100);

            equal(layerText(editor), editor.textarea.value, "Source after resize");
            assert(ready(editor), "Highlighting lost after resize.");
        } finally {
            removeEditor(editor);
        }
    });

    await check("path changes update language without modifying payload", async () => {
        const pathInput = document.createElement("input");
        pathInput.value = "example.js";
        fixture.append(pathInput);

        const source = "def greet():\r\n    return 42";
        const editor = createEditor({ source, pathInput });

        try {
            await until(() => ready(editor), "Initial file highlighting did not become ready.");

            pathInput.value = "example.py";
            pathInput.dispatchEvent(new Event("input"));

            assert(!ready(editor), "Stale file highlighting remained visible.");

            await until(() => ready(editor), "Python highlighting did not become ready.");

            const keywords = Array.from(editor.wrapper.querySelectorAll(".syntax-keyword"),
                node => node.textContent);

            assert(keywords.includes("def"), "Python function declaration was not highlighted.");
            equal(LineEditor.getValue(editor.textarea), source, "Language change altered source");

            pathInput.value = "example.unknown";
            pathInput.dispatchEvent(new Event("input"));

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 100);

            assert(!ready(editor), "Unsupported file language must use plain text.");
            equal(LineEditor.getValue(editor.textarea), source, "Fallback changed source");
        } finally {
            removeEditor(editor);
            pathInput.remove();
        }
    });

    await check("debouncing and IME composition hide stale highlighting", async () => {
        const editor = createEditor({
            source: '$value = "old"',
            language: "powershell"
        });

        try {
            await until(() => ready(editor), "Initial overlay did not become ready.");

            LineEditor.setValue(editor.textarea, '$value = "new"');

            assert(ready(editor), "Existing colors disappeared during tokenization debounce.");
            equal(layerText(editor), '$value = "new"', "Provisional overlay contains stale text.");
            assert(editor.wrapper.querySelector(".syntax-variable"), "Unchanged variable lost its color.");

            edit(editor.textarea, "updated", 10, 13);

            assert(ready(editor), "Native editing caused highlighting to disappear.");
            equal(layerText(editor), editor.textarea.value, "Provisional overlay after native edit");
            assert(editor.wrapper.querySelector(".syntax-variable"), "Native editing removed unaffected colors.");

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 50);

            assert(ready(editor), "Fresh highlighting did not replace provisional colors.");
            equal(layerText(editor), editor.textarea.value, "Final overlay after native edit");

            editor.textarea.dispatchEvent(new CompositionEvent("compositionstart"));

            LineEditor.setValue(editor.textarea, '$value = "最新"');

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 100);

            assert(!ready(editor), "Highlighting appeared during composition.");

            editor.textarea.dispatchEvent(new CompositionEvent("compositionend"));

            await until(() => ready(editor), "Highlighting did not resume after composition.");

            equal(layerText(editor), '$value = "最新"', "Updated composition text");
            equal(LineEditor.getValue(editor.textarea), '$value = "最新"', "Stored composition text");
        } finally {
            removeEditor(editor);
        }
    });

    await check("oversized input remains editable and falls back to plain text", async () => {
        const editor = createEditor({
            source: "x".repeat(SyntaxHighlight.LIMITS.maxLineLength + 1),
            language: "javascript"
        });

        try {
            await sleep(SyntaxHighlight.LIMITS.debounceMs + 100);

            assert(!ready(editor), "Oversized source should remain plain text.");

            equal(LineEditor.getValue(editor.textarea).length,
                SyntaxHighlight.LIMITS.maxLineLength + 1, "Oversized source length");

            LineEditor.setValue(editor.textarea, "const value = 42;");

            await until(() => ready(editor), "Highlighting did not recover for a smaller source.");

            equal(layerText(editor), "const value = 42;", "Recovered overlay");
        } finally {
            removeEditor(editor);
        }
    });

    await check("collapsed editors defer tokenization and resume when expanded", async () => {
        const originalRender = SyntaxHighlight.render;
        let renderCalls = 0;

        SyntaxHighlight.render = (...args) => {
            renderCalls++;
            return originalRender(...args);
        };

        const editor = createEditor({
            source: "const value = 42;",
            language: "javascript"
        }, true);

        try {
            await sleep(SyntaxHighlight.LIMITS.debounceMs + 150);

            equal(renderCalls, 0, "Collapsed editor performed unnecessary tokenization");
            assert(!ready(editor), "Collapsed editor has an active overlay.");

            editor.host.hidden = false;

            await until(() => ready(editor), "Expanded editor did not begin highlighting.");

            assert(renderCalls > 0, "Expanded editor did not tokenize source.");

            editor.host.hidden = true;

            await until(() => !ready(editor), "Collapsed editor retained its active overlay.");

            const count = renderCalls;
            LineEditor.setValue(editor.textarea, "const updated = true;");

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 150);

            equal(renderCalls, count, "Hidden source update triggered tokenization");

            editor.host.hidden = false;

            await until(() => ready(editor), "Re-expanded editor did not highlight.");

            equal(layerText(editor), "const updated = true;", "Re-expanded editor source");
        } finally {
            removeEditor(editor);
            SyntaxHighlight.render = originalRender;
        }
    });

    await check("disposing an editor cancels pending highlighting and removes listeners", async () => {
        const originalRender = SyntaxHighlight.render;
        let renderCalls = 0;

        SyntaxHighlight.render = (...args) => {
            renderCalls++;
            return originalRender(...args);
        };

        const pathInput = document.createElement("input");
        pathInput.value = "example.js";
        fixture.append(pathInput);

        const editor = createEditor({ source: "const value = 42;", pathInput });

        try {
            LineEditor.detach(editor.textarea);

            equal(editor.textarea.parentNode, editor.host, "Detached textarea parent");
            assert(!editor.wrapper.isConnected, "Detached wrapper is still connected.");

            editor.textarea.value = "updated";
            editor.textarea.dispatchEvent(new InputEvent("input"));

            pathInput.value = "example.py";
            pathInput.dispatchEvent(new Event("input"));

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 150);

            equal(renderCalls, 0, "Disposed editor performed tokenization");
            equal(LineEditor.getContainer(editor.textarea), editor.textarea, "Detached editor lookup");
        } finally {
            editor.host.remove();
            pathInput.remove();
            SyntaxHighlight.render = originalRender;
        }
    });

    await check("shared document highlights all input regions with one language context", async () => {
        const prefix = createEditor({
            source: "@agent-start\r\n",
            managedHighlight: true
        });

        const raw = createEditor({
            source: "~~:git status --short\n",
            managedHighlight: true
        });

        const suffix = createEditor({
            source: "@agent-end",
            managedHighlight: true
        });

        const shell = createEditor({
            source: "middle\n",
            managedHighlight: true
        }, true);

        let mode = "agent";

        function getEditors() {
            return {
                prefix: prefix.textarea,
                raw: mode === "agent" ? raw.textarea : shell.textarea,
                suffix: suffix.textarea
            };
        }

        function getParts() {
            return Object.fromEntries(Object.entries(getEditors()).map(
                ([key, textarea]) => [key, LineEditor.getValue(textarea)]
            ));
        }

        const controller = DocumentHighlight.create({
            getMode: () => mode,
            getParts,
            getEditors,
            shellLanguage: "powershell"
        });

        const editors = [prefix, raw, suffix, shell];

        for (const editor of editors) {
            editor.textarea.addEventListener("input", controller.refresh);
        }

        const originalTokenize = SyntaxHighlight.tokenize;
        let calls = 0;

        SyntaxHighlight.tokenize = (...args) => {
            calls++;
            return originalTokenize(...args);
        };

        try {
            controller.refresh();

            await until(() => editors.slice(0, 3).every(ready),
                "Shared Agent highlights did not become ready.");

            equal(calls, 1, "Expected one complete-document tokenization");

            assert(prefix.wrapper.querySelector(".syntax-agent-boundary"),
                "Prefix boundary was not highlighted.");

            assert(raw.wrapper.querySelector(".syntax-agent-tool"),
                "Raw tool lost context from the prefix.");

            assert(suffix.wrapper.querySelector(".syntax-agent-boundary"),
                "Suffix boundary was not highlighted.");

            for (const editor of editors.slice(0, 3)) {
                equal(layerText(editor), editor.textarea.value,
                    "Projected text differs from native textarea");
            }

            equal(LineEditor.getValue(prefix.textarea), "@agent-start\r\n",
                "Prefix source was normalized");

            edit(raw.textarea, " --porcelain", 18, 18);

            assert(ready(raw), "Editing a document-managed editor flashed plain text.");
            equal(layerText(raw), raw.textarea.value, "Provisional document projection is stale");
            assert(raw.wrapper.querySelector(".syntax-agent-tool"),
                "Unchanged invocation lost its color.");

            await until(() => calls === 2,
                "Document edit did not trigger one refreshed tokenization.");

            equal(layerText(raw), raw.textarea.value,
                "Refreshed projection differs from textarea.");

            const before = calls;

            controller.refresh();
            controller.refresh();

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 50);

            equal(calls, before, "Unchanged source was retokenized");

            // Remove the start marker. Raw invocation colors must update
            // even though the Raw textarea itself has not changed.
            edit(prefix.textarea, "outside\n", 0, prefix.textarea.value.length);

            await until(() => !raw.wrapper.querySelector(".syntax-agent-tool"),
                "Raw context did not update after prefix changed.");

            // Switch language and preserve the same shared region editors.
            mode = "shell";
            raw.host.hidden = true;
            shell.host.hidden = false;

            LineEditor.setValue(prefix.textarea, "<# first\r\n");
            LineEditor.setValue(suffix.textarea, "#>\nWrite-Output 42");

            controller.refresh();

            await until(() => ready(shell) &&
                !!shell.wrapper.querySelector(".syntax-comment"),
                "PowerShell comment context did not cross editor boundaries.");

            equal(layerText(shell), "middle\n", "Shell projection text");
            equal(LineEditor.getValue(prefix.textarea), "<# first\r\n",
                "Mode switch altered exact prefix source.");

            assert(!suffix.wrapper.querySelector(".syntax-agent-boundary"),
                "Previous Agent tokens survived a mode change.");

            // The whole document exceeds the configured limit even
            // though an individual fragment can still be short.
            LineEditor.setValue(shell.textarea, "x".repeat(SyntaxHighlight.LIMITS.maxChars + 1));

            controller.refresh();

            assert(!ready(prefix) && !ready(shell) && !ready(suffix),
                "Oversized combined document retained active highlights.");

            LineEditor.setValue(shell.textarea, "middle\n");
            controller.refresh();

            await until(() => ready(shell),
                "Shared highlighting did not recover after reducing source size.");

            const count = calls;

            LineEditor.setValue(shell.textarea, "updated\n");
            controller.refresh();
            controller.dispose();

            await sleep(SyntaxHighlight.LIMITS.debounceMs + 50);

            equal(calls, count, "Disposed controller performed tokenization");
            assert(!ready(prefix) && !ready(shell) && !ready(suffix),
                "Disposed controller retained its overlays.");
        } finally {
            controller.dispose();
            SyntaxHighlight.tokenize = originalTokenize;

            for (const editor of editors) {
                editor.textarea.removeEventListener("input", controller.refresh);
                removeEditor(editor);
            }
        }
    });

    return results;
}

app.whenReady().then(async () => {
    const window = new BrowserWindow({
        show: false,
        width: 900,
        height: 650,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });

    try {
        await window.loadFile(path.join(__dirname, "line-editor-browser.html"));

        const results = await window.webContents.executeJavaScript(
            `(${verifyEditors.toString()})()`
        );

        for (const result of results) {
            fs.writeSync(1, `PASS: ${result}\n`);
        }

        fs.writeSync(1, `EDITOR_BROWSER_TESTS_PASSED=${results.length}\n`);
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