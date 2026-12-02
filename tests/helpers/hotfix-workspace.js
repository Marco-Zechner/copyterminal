async function verifyHotfixWorkspace() {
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
        const button = $(`${mode}Mode`);

        button.click();

        equal(button.getAttribute("aria-pressed"), "true",
            `Unable to select ${mode} mode`);
    }

    function replacement(oldSource, newSource) {
        return [
            '~~:replace path="agent-input" count=0 expected=1',
            "```",
            oldSource,
            "```",
            "```",
            newSource,
            "```"
        ].join("\n");
    }

    function batch(...tools) {
        return ["@hotfix-start", ...tools, "@hotfix-end"].join("\n");
    }

    function latestHotfixHistory() {
        const entries = Array.from(document.querySelectorAll(".history-entry"))
            .filter(entry => entry.querySelector(".history-toggle")
                ?.textContent.startsWith("Hotfix · "));

        assert(entries.length > 0, "Hotfix History entry missing");

        return entries.at(-1);
    }

    function publicationStatus() {
        return latestHotfixHistory()
            .querySelector(".history-hotfix-publication")?.dataset.state;
    }

    async function fix(instructions, expectedPublication) {
        selectMode("hotfix");
        setEditor("hotfixInput", instructions);

        equal($("runButton").textContent, "Fix", "Hotfix action label");

        assert(!$("runButton").disabled, "Fix unexpectedly disabled");

        $("runButton").click();

        await until(() => !$("runButton").disabled &&
            $("stopButton").disabled &&
            publicationStatus() === expectedPublication,
            `Hotfix did not finish with publication status ${expectedPublication}`);

        assert(value("outputText").includes("HOTFIX PUBLICATION"),
            "Publication result missing from visible output");

        const successful = ["applied", "unchanged"].includes(expectedPublication);

        equal($("agentMode").getAttribute("aria-pressed"), String(successful),
            "Fix selected the wrong workspace mode");

        equal($("hotfixMode").getAttribute("aria-pressed"), String(!successful),
            "Fix did not preserve the expected Hotfix mode");

        equal(value("hotfixInput"), successful ? "" : instructions,
            "Fix did not clear or retain its instructions appropriately");

        equal($("runButton").textContent, successful ? "Run" : "Fix",
            "Incorrect action after Hotfix completion");
    }

    function shortcut(id, key, shiftKey = false) {
        const editor = $(id);

        editor.focus();

        const event = new KeyboardEvent("keydown", {
            key,
            ctrlKey: true,
            shiftKey,
            bubbles: true,
            cancelable: true
        });

        editor.dispatchEvent(event);

        assert(event.defaultPrevented,
            `Canonical history shortcut ${key} was not handled`);
    }

    const original = "@agent-start\r\n~~:echo old\n~~:echo keep\r\n@agent-end";
    const corrected = original.replace("~~:echo old", "~~:echo new")
        .replace("~~:echo keep", "~~:echo retained");

    const correction = batch(
        replacement("~~:echo old", "~~:echo new"),
        replacement("~~:echo keep", "~~:echo retained")
    );

    const originalConfirm = window.confirm;
    let shellSource;

    try {
        await check("Hotfix publishes exact source through the real execution service", async () => {
            selectMode("shell");

            shellSource = value("inputText");

            selectMode("agent");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("agentRawInput", original);

            await fix(correction, "applied");

            equal(value("agentRawInput"), corrected,
                "Hotfix did not publish the exact corrected source");

            equal(value("hotfixInput"), "",
                "Successful execution did not clear Hotfix instructions");

            equal($("agentMode").getAttribute("aria-pressed"), "true",
                "Successful execution did not return to Agent");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("done"),
                "Successful Hotfix was not recorded as done");

            assert($("status").textContent.includes("Agent document corrected"),
                "Successful publication was not reported");

            selectMode("agent");

            equal(value("agentRawInput"), corrected,
                "Switching to Agent changed the corrected document");
        });

        await check("Hotfix publication is a single canonical undo and redo operation", async () => {
            shortcut("agentRawInput", "z");

            equal(value("agentRawInput"), original,
                "Undo did not restore the complete original document");

            shortcut("agentRawInput", "y");

            equal(value("agentRawInput"), corrected,
                "Redo did not restore the complete correction");

            shortcut("agentRawInput", "z");
            shortcut("agentRawInput", "z", true);

            equal(value("agentRawInput"), corrected,
                "Ctrl+Shift+Z did not restore the complete correction");
        });

        await check("A failed later Hotfix tool discards earlier successful changes", async () => {
            const failing = batch(
                replacement("~~:echo new", "~~:echo must-not-apply"),
                replacement("nonexistent marker", "unexpected replacement")
            );

            await fix(failing, "not-applied");

            equal(value("agentRawInput"), corrected,
                "Failed Hotfix leaked a partial modification");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("failed"),
                "Failed Hotfix was not recorded as failed");

            $("rawOutputMode").click();

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Failure publication diagnostics missing from Raw output");

            $("processedOutputMode").click();

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Failure publication diagnostics missing from Processed output");
        });

        await check("Hotfix duplicates depend on both instructions and original target", async () => {
            selectMode("agent");
            setEditor("agentRawInput", original);
            selectMode("hotfix");
            setEditor("hotfixInput", correction);

            const dialog = $("duplicateExecutionDialog");
            const previousOutput = value("outputText");

            function historyIdentity() {
                return Array.from(document.querySelectorAll("[data-history-load]"),
                    button => button.dataset.historyLoad).join(",");
            }

            const previousHistory = historyIdentity();

            async function openDuplicate() {
                $("runButton").click();

                await until(() => dialog.open,
                    "Identical Hotfix did not request duplicate confirmation");

                assert($("runButton").disabled,
                    "Fix remained available during confirmation");

                equal(document.activeElement, $("duplicateExecutionCancel"),
                    "Duplicate dialog did not focus Cancel");

                equal($("duplicateExecutionTitle").textContent, "Duplicate Hotfix",
                    "Duplicate dialog used the wrong title");

                equal($("duplicateExecutionConfirm").textContent, "Fix again",
                    "Duplicate dialog used the wrong action label");

                equal($("duplicateExecutionRoot").textContent, "Target: agent-input",
                    "Duplicate dialog incorrectly displayed a filesystem root");

                assert($("duplicateExecutionMessage").textContent.includes("same Agent document"),
                    "Duplicate explanation omitted the matching target");

                equal($("duplicateExecutionMatches").children.length, 1,
                    "Duplicate dialog returned incorrect matching attempts");

                equal(document.querySelectorAll('.history-entry[data-duplicate-match="true"]').length,
                    1, "Matching Hotfix was not highlighted in History");
            }

            async function expectNoExecution(status) {
                await until(() => !dialog.open && !$("runButton").disabled &&
                    $("status").textContent === status,
                    "Duplicate preparation did not settle correctly");

                equal(historyIdentity(), previousHistory,
                    "Cancelled or stale duplicate created a History entry");

                equal(value("outputText"), previousOutput,
                    "Cancelled or stale duplicate changed previous output");

                equal(document.querySelectorAll('.history-entry[data-duplicate-match="true"]').length,
                    0, "Duplicate History highlighting was not cleared");
            }

            await openDuplicate();

            for (let i = 0; i < 3; i++) {
                $("runButton").dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }

            $("duplicateExecutionCancel").click();
            await expectNoExecution("Duplicate Hotfix cancelled");

            equal(value("agentRawInput"), original,
                "Cancelled duplicate modified Agent source");

            await openDuplicate();

            const editedTarget = original.replace("~~:echo keep", "~~:echo concurrent edit");

            setEditor("agentRawInput", editedTarget);
            $("duplicateExecutionConfirm").click();

            await expectNoExecution("Hotfix instructions or Agent document changed. Press Fix again.");

            equal(value("agentRawInput"), editedTarget,
                "Stale target approval overwrote a newer Agent revision");

            setEditor("agentRawInput", original);

            await openDuplicate();

            const editedInstructions = correction.replace("~~:echo new", "~~:echo concurrent instruction");

            setEditor("hotfixInput", editedInstructions);
            $("duplicateExecutionConfirm").click();

            await expectNoExecution("Hotfix instructions or Agent document changed. Press Fix again.");

            equal(value("hotfixInput"), editedInstructions,
                "Stale instruction approval discarded newer edits");

            equal(value("agentRawInput"), original,
                "Stale instruction approval modified the Agent target");

            const differentTarget = original.replace("@agent-end",
                "~~:echo additional content\n@agent-end");

            const expected = differentTarget
                .replace("~~:echo old", "~~:echo new")
                .replace("~~:echo keep", "~~:echo retained");

            selectMode("agent");
            setEditor("agentRawInput", differentTarget);

            await fix(correction, "applied");

            assert(!dialog.open,
                "Different target incorrectly triggered duplicate confirmation");

            equal(value("agentRawInput"), expected,
                "Correction against a different target was not applied");
        });

        await check("Loading Hotfix History restores instructions without publishing its target", async () => {
            const entry = latestHotfixHistory();
            const currentAgent = value("agentRawInput");
            const savedOutput = value("outputText");

            setEditor("hotfixInput", batch("~~:echo different instructions"));

            selectMode("agent");
            const newerAgent = currentAgent + "\n";
            setEditor("agentRawInput", newerAgent);

            entry.querySelector("[data-history-load]").click();

            equal($("hotfixMode").getAttribute("aria-pressed"), "true",
                "History did not restore Hotfix mode");

            equal(value("hotfixInput"), correction,
                "History did not restore the exact instructions");

            equal(value("outputText"), savedOutput,
                "History did not restore the displayed output");

            equal(value("agentRawInput"), newerAgent,
                "Loading Hotfix History modified the Agent target");
        });

        await check("Hotfix preserves shared fragments and inactive Shell input", async () => {
            selectMode("agent");

            setEditor("inputPrefix", "@agent-start");
            setEditor("agentRawInput", "~~:echo original");
            setEditor("inputSuffix", "@agent-end");

            assert($("shareInputFragments").checked,
                "Expected restored shared-fragment setting");

            await fix(batch(
                replacement("@agent-start", "changed prefix")
            ), "rejected");

            equal(value("agentRawInput"), "~~:echo original",
                "Rejected fragment correction modified Agent Raw");

            selectMode("agent");

            equal(value("inputPrefix"), "@agent-start",
                "Hotfix changed shared input prefix");

            equal(value("inputSuffix"), "@agent-end",
                "Hotfix changed shared input suffix");

            selectMode("shell");

            equal(value("inputText"), shellSource,
                "Hotfix modified inactive Shell source");

            equal(value("inputPrefix"), "@agent-start",
                "Hotfix changed Shell's shared prefix");

            equal(value("inputSuffix"), "@agent-end",
                "Hotfix changed Shell's shared suffix");
        });
        await check("Unsupported Hotfix tools produce copyable failures without execution", async () => {
            selectMode("agent");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("agentRawInput", original);

            await fix(batch("~~:exec Write-Output forbidden"), "not-applied");

            equal(value("agentRawInput"), original,
                "Unsupported tool modified Agent source");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("failed"),
                "Unsupported tool was not recorded as failed");

            $("rawOutputMode").click();

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Unsupported tool failure missing from Raw output");

            $("processedOutputMode").click();

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Unsupported tool failure missing from Processed output");
        });

        await check("Read-only Hotfix succeeds without changing Agent source", async () => {
            const before = value("agentRawInput");
            const captured = LineEditor.capture($("agentRawInput"));

            await fix(batch('~~:read path="agent-input"'), "unchanged");

            equal(value("agentRawInput"), before,
                "Read-only Hotfix changed Agent source");

            assert(LineEditor.matchesCapture($("agentRawInput"), captured),
                "Read-only Hotfix invalidated the original document revision");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("done"),
                "Read-only Hotfix was not recorded as successful");
        });

        async function startDelayedCorrection(label) {
            selectMode("agent");
            setEditor("agentRawInput", original);
            selectMode("hotfix");

            setEditor("hotfixInput", batch(
                replacement("~~:echo old", "~~:echo concurrent correction"),
                `~~:echo publication-window-${label}`
            ));

            $("runButton").click();

            await until(() => !$("stopButton").disabled,
                "Delayed Hotfix did not begin");

            assert($("runButton").disabled,
                "Fix remained enabled during execution");

            $("agentMode").click();

            equal($("hotfixMode").getAttribute("aria-pressed"), "true",
                "Mode changed while Hotfix was running");
        }

        async function expectRejectedPublication() {
            await until(() => !$("runButton").disabled &&
                $("stopButton").disabled &&
                publicationStatus() === "rejected",
                "Concurrent modification did not reject publication");

            assert(latestHotfixHistory().querySelector(".history-hotfix-publication")
                .textContent.includes("Execution: successful"),
                "Backend success was not distinguished from publication failure");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("failed"),
                "Rejected publication was incorrectly recorded as successful");

            assert(value("outputText").includes("Agent document changed"),
                "Concurrent modification diagnostic missing");
        }

        await check("Concurrent Agent modifications reject successful Hotfix proposals", async () => {
            await startDelayedCorrection("changed");

            const userSource = original.replace("~~:echo old", "~~:echo user edit");

            // Simulate a competing renderer-side document update while
            // the actual backend result is still awaiting publication.
            setEditor("agentRawInput", userSource);

            await expectRejectedPublication();

            equal(value("agentRawInput"), userSource,
                "Hotfix overwrote the competing document update");
        });

        await check("Restoring Agent text cannot restore a stale Hotfix capture", async () => {
            await startDelayedCorrection("restored");

            const captured = LineEditor.capture($("agentRawInput"));

            setEditor("agentRawInput", original + "\n");
            setEditor("agentRawInput", original);

            equal(value("agentRawInput"), original,
                "Test did not restore the original source");

            assert(!LineEditor.matchesCapture($("agentRawInput"), captured),
                "Restored text incorrectly restored document revision");

            await expectRejectedPublication();

            equal(value("agentRawInput"), original,
                "Hotfix accepted a stale capture after source restoration");
        });

        await check("Stop interrupts a real Hotfix worker without publishing partial changes", async () => {
            const expensiveLine = "a".repeat(30000) + "!";
            const target = [
                "@agent-start",
                "~~:echo old",
                expensiveLine,
                "@agent-end"
            ].join("\n");

            selectMode("agent");
            setEditor("agentRawInput", target);
            selectMode("hotfix");

            setEditor("hotfixInput", batch(
                replacement("~~:echo old", "~~:echo must-not-apply"),
                "~~:section timeout=15000",
                '~~:search path="agent-input" query="^(a+)+$" regex=true'
            ));

            const lifecycle = [];
            let searchStarted = false;

            window.copyTerminal.onOutput(frame => {
                if (!frame?.event) return;

                lifecycle.push(frame);

                if (frame.event === "tool-start" && frame.title === "search") {
                    searchStarted = true;
                }
            });

            $("runButton").click();

            try {
                await until(() => !$("stopButton").disabled && searchStarted,
                    "Expensive Hotfix search did not dispatch its start event");

                // Allow the dispatched request to reach the worker.
                await sleep(100);

                assert(!$("stopButton").disabled,
                    "Hotfix settled before cancellation could be requested");

                $("stopButton").click();

                await until(() => !$("runButton").disabled &&
                    $("stopButton").disabled &&
                    publicationStatus() === "not-applied",
                    "Stopped Hotfix did not settle");

                const endings = lifecycle.filter(frame =>
                    frame.event === "tool-end");

                equal(JSON.stringify(endings.map(frame => frame.status)),
                    JSON.stringify(["done", "interrupted"]),
                    "Unexpected cancellation tool outcomes");

                assert(!lifecycle.some(frame =>
                    frame.event === "section-failed" && frame.timedOut),
                    "Search timed out instead of being stopped by the user");
            } finally {
                if (!$("stopButton").disabled) $("stopButton").click();
            }

            equal(value("agentRawInput"), target,
                "Stopped Hotfix published working-copy changes");

            assert(latestHotfixHistory().querySelector(".history-toggle")
                .textContent.includes("stopped"),
                "Interrupted Hotfix was not recorded as stopped");

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Stopped Hotfix did not retain publication diagnostics");

            assert($("status").textContent.includes("stopped"),
                "Stop did not report the final execution outcome");

            selectMode("agent");
            setEditor("agentRawInput", original);
        });
    } finally {
        window.confirm = originalConfirm;
    }

    return results;
}

module.exports = { verifyHotfixWorkspace };