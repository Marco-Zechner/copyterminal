async function verifyHotfixClipboardWorkspace(data) {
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

    async function until(predicate, message, timeout = 8000) {
        const start = performance.now();

        while (!predicate()) {
            if (performance.now() - start > timeout) {
                throw new Error(`${message}\nCurrent status: ${$("status").textContent}`);
            }

            await sleep(20);
        }
    }

    async function check(name, operation) {
        await operation();
        results.push(name);
    }

    function setEditor(id, source) {
        const editor = $(id);

        LineEditor.setValue(editor, source);
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    function value(id) {
        return LineEditor.getValue($(id));
    }

    function selectMode(mode) {
        $(`${mode}Mode`).click();
        equal($(`${mode}Mode`).getAttribute("aria-pressed"), "true",
            `Unable to select ${mode}`);
    }

    function selectedMode(mode) {
        return $(`${mode}Mode`).getAttribute("aria-pressed") === "true";
    }

    function nativePaste(id, text, wholeDocument = false) {
        const editor = $(id);

        editor.focus();

        if (wholeDocument) {
            editor.select();
        } else {
            editor.setSelectionRange(0, 0);
        }

        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);

        const event = new ClipboardEvent("paste", {
            clipboardData, bubbles: true, cancelable: true
        });

        editor.dispatchEvent(event);

        return event.defaultPrevented;
    }

    const originalConfirm = window.confirm;
    let confirmations = 0;

    function allowReplacement() {
        window.confirm = () => {
            confirmations++;
            return true;
        };
    }

    function denyReplacement() {
        window.confirm = () => {
            confirmations++;
            return false;
        };
    }

    function assertIdle() {
        assert($("stopButton").disabled,
            "Clipboard extraction automatically began execution");
    }

    try {
        allowReplacement();

        await check("Toolbar combined paste separates exact Agent and Hotfix source", async () => {
            selectMode("agent");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("agentRawInput", "previous Agent document");

            $("pasteButton").click();

            await until(() => selectedMode("hotfix") &&
                value("hotfixInput") === data.correction,
                "Combined toolbar paste did not select Hotfix");

            equal(value("agentRawInput"), data.agent,
                "Combined paste changed the exact Agent portion");

            equal(value("agentRawInput") + value("hotfixInput"),
                data.combined, "Combined source was not preserved exactly");

            assertIdle();
        });

        await check("Toolbar Paste replaces Hotfix instructions without confirmation", async () => {
            selectMode("agent");

            const beforeAgent = value("agentRawInput");
            const beforeHotfix = value("hotfixInput");
            const beforeConfirmations = confirmations;

            assert(beforeHotfix && beforeHotfix !== data.standalone,
                "Fixture must replace a nonempty, different Hotfix document");

            denyReplacement();

            $("pasteButton").click();

            await until(() => selectedMode("hotfix") &&
                value("hotfixInput") === data.standalone,
                "Standalone paste did not immediately replace Hotfix instructions");

            equal(confirmations, beforeConfirmations,
                "Standalone paste unexpectedly displayed confirmation");

            equal(value("agentRawInput"), beforeAgent,
                "Standalone paste modified Agent source");

            assertIdle();

            // The second standalone clipboard fixture is consumed in
            // Hotfix mode, verifying direct toolbar replacement as well.
            setEditor("hotfixInput", beforeHotfix);

            $("pasteButton").click();

            await until(() => selectedMode("hotfix") &&
                value("hotfixInput") === data.standalone,
                "Direct Hotfix paste did not replace existing instructions");

            equal(confirmations, beforeConfirmations,
                "Direct Hotfix paste unexpectedly displayed confirmation");

            equal(value("agentRawInput"), beforeAgent,
                "Direct Hotfix paste modified Agent source");

            assertIdle();
        });

        await check("Malformed combined clipboard source preserves both documents", async () => {
            selectMode("agent");

            const beforeDiagnosticHistoryCount = document.querySelectorAll("[data-history-load]").length;
            const beforeAgent = value("agentRawInput");
            const beforeHotfix = value("hotfixInput");

            $("pasteButton").click();

            await until(() => $("status").textContent === "Hotfix extraction failed · See output",
                "Malformed clipboard source did not receive a concise failure status");

            assert($("outputText").value.includes("[Hotfix extraction failed]"),
                "Extraction diagnostic was not displayed in output");
            assert($("outputText").value.includes("Clipboard source was not applied."),
                "Extraction diagnostic omitted the rejected-paste explanation");
            equal(document.querySelectorAll("[data-history-load]").length, beforeDiagnosticHistoryCount,
                "Rejected clipboard extraction created or removed execution History");
            equal(getComputedStyle($("status")).textOverflow, "ellipsis",
                "Status messages are not protected against toolbar overflow");

            equal(value("agentRawInput"), beforeAgent,
                "Malformed extraction modified Agent source");

            equal(value("hotfixInput"), beforeHotfix,
                "Malformed extraction modified Hotfix source");

            assert(selectedMode("agent"),
                "Malformed extraction switched workspace mode");

            assertIdle();
        });

        await check("Combined toolbar paste cannot silently overwrite Agent fragments", async () => {
            const beforeAgent = value("agentRawInput");
            const beforeHotfix = value("hotfixInput");

            setEditor("inputPrefix", "existing prefix\r\n");
            setEditor("inputSuffix", "\nexisting suffix");

            $("pasteButton").click();

            await until(() => $("status").textContent === "Paste rejected · See output"
                && $("outputText").value.includes("requires empty Agent prefix and suffix"),
                "Combined paste did not reject existing fragments with detailed output");
            equal($("status").dataset.state, "error", "Fragment conflict did not report an error");
            assert($("outputText").value.includes("Preserve or move those fragments"), "Fragment resolution guidance was lost");

            equal(value("agentRawInput"), beforeAgent,
                "Fragment conflict modified Agent Raw");

            equal(value("hotfixInput"), beforeHotfix,
                "Fragment conflict modified Hotfix instructions");

            equal(value("inputPrefix"), "existing prefix\r\n",
                "Combined paste modified prefix");

            equal(value("inputSuffix"), "\nexisting suffix",
                "Combined paste modified suffix");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");

            assertIdle();
        });

        await check("Native combined paste requires complete selection and preserves exact source", async () => {
            const beforeAgent = value("agentRawInput");
            const beforeHotfix = value("hotfixInput");

            assert(nativePaste("agentRawInput", data.combined),
                "Protocol paste was not intercepted");

            await until(() => $("status").textContent === "Paste rejected · See output"
                && $("outputText").value.includes("Select the entire editor"),
                "Partial-selection combined paste was not rejected with detailed output");
            equal($("status").dataset.state, "error", "Partial-selection rejection did not report an error");

            equal(value("agentRawInput"), beforeAgent,
                "Partial-selection paste modified Agent source");

            equal(value("hotfixInput"), beforeHotfix,
                "Partial-selection paste modified Hotfix source");

            const beforeConfirmations = confirmations;

            assert(nativePaste("agentRawInput", data.combined, true),
                "Whole-document protocol paste was not intercepted");

            await until(() => selectedMode("hotfix") &&
                value("hotfixInput") === data.correction,
                "Native combined paste did not select Hotfix");

            equal(value("agentRawInput"), data.agent,
                "Native combined paste changed Agent source");

            equal(value("hotfixInput"), data.correction,
                "Native combined paste changed Hotfix source");

            equal(confirmations, beforeConfirmations,
                "Native combined paste unexpectedly confirmed replacement");

            assertIdle();
        });

        await check("Native paste preserves literal fenced examples and ordinary editing", async () => {
            selectMode("agent");

            setEditor("agentRawInput", "original\r\n");

            const literal = [
                "```text", "@hotfix-start",
                "~~:echo literal example", "@hotfix-end", "```"
            ].join("\r\n") + "\n";

            assert(nativePaste("agentRawInput", literal, true),
                "Potential protocol markers were not inspected");

            await until(() => value("agentRawInput") === literal,
                "Literal fenced example was not inserted exactly");

            assert(selectedMode("agent"),
                "Literal fenced markers triggered a mode switch");

            equal(value("hotfixInput"), data.correction,
                "Literal fenced paste modified Hotfix instructions");

            assert(!nativePaste("agentRawInput", "ordinary text"),
                "Ordinary native paste was incorrectly intercepted");

            assertIdle();
        });
    } finally {
        window.confirm = originalConfirm;
    }

    return results;
}

module.exports = { verifyHotfixClipboardWorkspace };