async function verifyHotfixRenderedWorkspace() {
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

    function value(id) {
        return LineEditor.getValue($(id));
    }

    function setEditor(id, source) {
        const editor = $(id);

        LineEditor.setValue(editor, source);
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    function editField(field, text) {
        assert(field, "Expected editable field is missing");

        field.value = text;
        field.dispatchEvent(new InputEvent("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function selectMode(mode) {
        $(`${mode}Mode`).click();

        equal($(`${mode}Mode`).getAttribute("aria-pressed"), "true",
            `Unable to select ${mode}`);
    }

    async function selectView(view) {
        const button = $(`${view}InputMode`);

        assert(!button.disabled, `${view} input view is disabled`);

        button.click();

        await until(() => button.getAttribute("aria-pressed") === "true",
            `Unable to select ${view} input view`);
    }

    function form(type) {
        const element = $("agentInputArea")
            .querySelector(`.agent-module[data-module-type="${type}"]`);

        assert(element, `Rendered ${type} form missing`);

        return element;
    }

    function selectGridModule(type) {
        const index = AgentUI.getOriginalModules()
            .findIndex(module => module?.type === type);

        assert(index >= 0, `Grid module ${type} missing`);
        assert(AgentUI.selectModule(index), `Unable to select Grid module ${type}`);

        return form(type);
    }

    function replacement(oldText, newText) {
        return [
            '~~:replace path="agent-input" count=0 expected=1',
            "```", oldText, "```",
            "```", newText, "```"
        ].join("\n");
    }

    function batch(...tools) {
        return ["@hotfix-start", ...tools, "@hotfix-end"].join("\n");
    }

    function setReplacementPayload(element, text) {
        const editors = element.querySelectorAll("textarea");

        equal(editors.length, 2, "Replacement must expose two payload editors");

        LineEditor.setValue(editors[1], text);
        editors[1].dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    const originalAgent = "@agent-start\r\n~~:echo original\n@agent-end";
    const originalConfirm = window.confirm;

    const richInstructions = [
        "@hotfix-start\r\n",
        '~~:section title="Rendered verification"\n',
        '~~:read path="agent-input"\r\n',
        '~~:search path="agent-input" query="original"\n',
        replacement("~~:echo original", "~~:echo corrected") + "\r\n",
        '~~:overwrite-lines path="agent-input" start=1 endExclude=2\n',
        "```\r\n~~:echo overwritten\n```\r\n",
        '~~:patch path="agent-input" dryRun=true\n',
        "```diff\n@@ -2 +2 @@\n-~~:echo original\n+~~:echo patched\n```\r\n",
        "~~:help\n",
        "~~:echo verification\r\n",
        "@hotfix-end"
    ].join("");

    try {
        window.confirm = () => {
            throw new Error("Unexpected confirmation during rendered Hotfix verification");
        };

        selectMode("agent");
        await selectView("raw");

        setEditor("inputPrefix", "");
        setEditor("inputSuffix", "");
        setEditor("agentRawInput", originalAgent);

        selectMode("hotfix");
        setEditor("hotfixInput", richInstructions);

        await check("Hotfix Raw, Tools and Grid preserve exact unchanged source", async () => {
            assert(!$("inputViewToggle").hidden,
                "Hotfix input view selector is hidden");

            await selectView("tools");

            equal(AgentUI.getProtocolMode(), "hotfix",
                "Shared renderer was not configured for Hotfix");

            assert(!$("agentRenderedArea").hidden,
                "Rendered Hotfix area is hidden");

            assert($("hotfixInputArea").hidden,
                "Raw Hotfix area remained visible in Tools");

            equal(AgentUI.getChanges().length, 0,
                "Initial Hotfix form defaults changed original instructions");

            await selectView("grid");

            for (const type of ["read", "search", "replace", "overwrite-lines", "patch", "help", "echo", "section"]) {
                selectGridModule(type);
            }

            equal(AgentUI.getChanges().length, 0,
                "Lazy Grid forms modified original Hotfix instructions");

            await selectView("raw");

            equal(value("hotfixInput"), richInstructions,
                "Hotfix presentation round trip changed physical source");

            equal(value("agentRawInput"), originalAgent,
                "Presentation round trip changed Agent target");
        });

        await check("Rendered Hotfix controls expose only supported document operations", async () => {
            await selectView("tools");

            for (const type of ["read", "search", "replace", "overwrite-lines", "patch"]) {
                const element = form(type);
                const target = Array.from(element.querySelectorAll("input"))
                    .find(field => field.value === "agent-input");

                assert(target, `Missing virtual target for ${type}`);
                assert(target.readOnly, `${type} target must be read-only`);
            }

            const search = form("search");

            for (const placeholder of [
                "Include ignored files", "Maximum files", "Maximum depth"
            ]) {
                assert(!Array.from(search.querySelectorAll("input"))
                    .some(field => field.placeholder === placeholder),
                    `Hotfix Search exposed filesystem option: ${placeholder}`);
            }

            assert(!search.textContent.includes("Maximum directory depth"),
                "Hotfix Search exposed a directory depth control");

            const help = form("help").querySelector("select");
            const choices = Array.from(help.options).map(option => option.textContent);

            equal(JSON.stringify(choices), JSON.stringify([
                "List available tools", "read", "search", "replace",
                "overwrite-lines", "patch", "echo", "help"
            ]), "Incorrect restricted Help choices");

            const query = search.querySelector('input[placeholder="Search text or regex..."]');

            editField(query, "changed query");

            const changes = AgentUI.getChanges();
            const updated = changes.find(change => change.updated.type === "search")?.updated;

            assert(updated, "Edited Search did not produce a module change");

            equal(updated.args.query, "changed query",
                "Edited Search query missing");

            for (const name of ["all", "maxFiles", "depth"]) {
                assert(!Object.hasOwn(updated.args, name),
                    `Search introduced unsupported argument ${name}`);
            }

            await selectView("raw");

            const parsed = await window.copyTerminal.parseHotfixInput(value("hotfixInput"));

            assert(parsed.ok, `Edited Search instructions failed parsing: ${parsed.error}`);

            equal(parsed.modules.find(module => module.type === "search").args.query,
                "changed query", "Search edit did not synchronize to Raw");
        });

        await check("Switching protocols synchronizes Hotfix forms without contaminating Agent forms", async () => {
            const instructions = batch(
                replacement("~~:echo original", "~~:echo initial correction")
            );

            setEditor("hotfixInput", instructions);
            await selectView("tools");

            setReplacementPayload(form("replace"), "~~:echo saved correction");

            selectMode("agent");

            equal(value("hotfixInput"),
                instructions.replace("initial correction", "saved correction"),
                "Switching to Agent discarded Hotfix edits");

            equal(value("agentRawInput"), originalAgent,
                "Hotfix editing unexpectedly modified Agent source");

            await selectView("tools");

            equal(AgentUI.getProtocolMode(), "agent",
                "Agent inherited Hotfix renderer configuration");

            assert(!$("agentInputArea").querySelector('[data-module-type="replace"]'),
                "Agent reused Hotfix replacement form");

            selectMode("hotfix");

            await selectView("grid");

            equal(AgentUI.getProtocolMode(), "hotfix",
                "Hotfix inherited Agent renderer configuration");

            const restored = selectGridModule("replace");

            equal(LineEditor.getValue(restored.querySelectorAll("textarea")[1]),
                "~~:echo saved correction",
                "Reopening Hotfix did not restore synchronized edits");

            await selectView("raw");
        });

        await check("Hotfix live diagnostics follow unsynchronized Tools and Grid edits", async () => {
            const instructions = batch('~~:read path="agent-input"');

            setEditor("hotfixInput", instructions);
            await selectView("tools");

            const read = form("read");
            const target = Array.from(read.querySelectorAll("input"))
                .find(field => field.value === "agent-input");

            assert(target?.readOnly, "Read target must remain read-only");

            // Deliberately inject an invalid value to exercise diagnostic
            // projection independently of the read-only UI safeguard.
            editField(target, "forbidden-target");

            await until(() => read.dataset.diagnosticSeverity === "error",
                "Tools did not receive the restricted-target diagnostic");

            equal(value("hotfixInput"), instructions,
                "Live diagnostics prematurely synchronized rendered edits");

            await selectView("grid");

            const gridRead = selectGridModule("read");
            const index = AgentUI.getOriginalModules()
                .findIndex(module => module.type === "read");

            const block = $("agentInputArea")
                .querySelector(`.agent-grid-block[data-module-index="${index}"]`);

            assert(block, "Read Grid block missing");

            await until(() => gridRead.dataset.diagnosticSeverity === "error" &&
                block.dataset.diagnosticSeverity === "error",
                "Grid did not retain the rendered diagnostic");

            editField(target, "agent-input");

            await until(() => !gridRead.dataset.diagnosticSeverity &&
                !block.dataset.diagnosticSeverity,
                "Corrected Hotfix form retained stale diagnostics");

            await selectView("raw");

            equal(value("hotfixInput"), instructions,
                "Restoring rendered input changed the original instruction");
        });

        async function verifyFix(view, oldText, newText, editedText) {
            selectMode("agent");

            const target = `@agent-start\r\n~~:echo ${oldText}\n@agent-end`;

            setEditor("agentRawInput", target);

            selectMode("hotfix");

            const instructions = batch(
                replacement(`~~:echo ${oldText}`, `~~:echo ${newText}`)
            );

            setEditor("hotfixInput", instructions);
            await selectView(view);

            const element = view === "grid"
                ? selectGridModule("replace") : form("replace");

            setReplacementPayload(element, `~~:echo ${editedText}`);

            equal(value("hotfixInput"), instructions,
                "Rendered edit unexpectedly modified Raw before Fix");

            $("runButton").click();

            const expected = target.replace(
                `~~:echo ${oldText}`, `~~:echo ${editedText}`
            );

            await until(() => $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("agentRawInput") === expected,
                `Fix from ${view} did not publish edited instructions`);

            equal(value("agentRawInput"), expected,
                `Fix from ${view} changed unrelated source`);

            equal(value("hotfixInput"), "",
                `Fix from ${view} did not clear its instructions`);

            equal($("agentMode").getAttribute("aria-pressed"), "true",
                `Fix from ${view} did not return to Agent`);

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Successful Fix did not return to Agent Raw");

            equal(AgentUI.getChanges().length, 0,
                "Successful Fix left unsynchronized rendered edits");

            equal(AgentUI.getOriginalModules().length, 0,
                "Successful Fix retained stale rendered modules");

            assert(value("outputText").includes("HOTFIX PUBLICATION"),
                "Rendered Fix output lacks publication result");

            const historyIds = Array.from(
                document.querySelectorAll("[data-history-load]"),
                button => Number(button.dataset.historyLoad)
            );

            assert(historyIds.length, "Rendered Hotfix History entry missing");

            const historyId = Math.max(...historyIds);
            const savedInstructions = instructions.replace(
                `~~:echo ${newText}`, `~~:echo ${editedText}`
            );

            selectMode("hotfix");

            equal(value("hotfixInput"), "",
                "Returning to Hotfix restored cleared instructions");

            setEditor("hotfixInput", batch("~~:echo unrelated instructions"));

            selectMode("agent");

            const newerTarget = target.replace(oldText, `${editedText} newer target`);

            setEditor("agentRawInput", newerTarget);

            const load = document.querySelector(`[data-history-load="${historyId}"]`);

            assert(load, "Rendered Hotfix History Load action missing");

            load.click();

            await until(() =>
                $("hotfixMode").getAttribute("aria-pressed") === "true" &&
                $(`${view}InputMode`).getAttribute("aria-pressed") === "true",
                "History did not restore the Hotfix presentation");

            equal(value("hotfixInput"), savedInstructions,
                "History did not restore exact Hotfix instructions");

            equal(value("agentRawInput"), newerTarget,
                "Loading Hotfix History overwrote the current Agent target");

            equal(LineEditor.getValue(form("replace").querySelectorAll("textarea")[1]),
                `~~:echo ${editedText}`,
                "History did not restore the approved replacement form");

            assert(value("outputText").includes("Agent validation: valid"),
                "History did not restore the original validation output");

            function navigationRow() {
                const row = document.querySelector(
                    `[data-history-navigate="${historyId}"][data-history-node="agent-tool-1"]`
                );

                assert(row, "Hotfix tool History navigation row missing");

                return row;
            }

            function navigate() {
                navigationRow().click();

                equal(navigationRow().dataset.navigationSelected, "true",
                    "Hotfix invocation was not selected");

                equal(value("agentRawInput"), newerTarget,
                    "History navigation changed the current Agent target");

                equal(value("hotfixInput"), savedInstructions,
                    "History navigation changed the instruction source");
            }

            function verifyOutputSelection() {
                const editor = $("outputText");
                const selected = editor.value.slice(
                    editor.selectionStart, editor.selectionEnd
                );

                assert(selected.includes("1 replacements") ||
                    selected.includes("~~:replace"),
                    `Hotfix output navigation selected incorrect content: ${selected}`);

                assert(LineEditor.getContainer(editor)
                    .querySelector(".history-range-band"),
                    "Hotfix output navigation highlight missing");
            }

            navigate();
            verifyOutputSelection();

            const moduleIndex = AgentUI.getOriginalModules()
                .findIndex(module => module.type === "replace");

            assert(moduleIndex >= 0,
                "Historical replacement module missing");

            equal(AgentUI.getSelection(), moduleIndex,
                "History navigation selected the wrong rendered module");

            const otherView = view === "grid" ? "tools" : "grid";

            await selectView(otherView);
            navigate();
            verifyOutputSelection();

            equal(AgentUI.getSelection(), moduleIndex,
                "Navigation selected the wrong module after changing presentation");

            await selectView("raw");

            navigate();

            const rawEditor = $("hotfixInput");
            const selectedSource = rawEditor.value.slice(
                rawEditor.selectionStart, rawEditor.selectionEnd
            );

            assert(selectedSource.includes('~~:replace path="agent-input"'),
                "Raw navigation did not select the historical invocation");

            assert(selectedSource.includes(`~~:echo ${editedText}`),
                "Raw navigation omitted the historical replacement payload");

            $("rawOutputMode").click();

            verifyOutputSelection();

            equal(navigationRow().dataset.navigationSelected, "true",
                "Switching output views lost the selected invocation");

            $("processedOutputMode").click();

            verifyOutputSelection();

            const changedInstructions = savedInstructions.replace(
                `~~:echo ${editedText}`, "~~:echo unsaved navigation edit"
            );

            setEditor("hotfixInput", changedInstructions);

            navigationRow().click();

            assert($("status").textContent.includes("Current input differs"),
                "Modified Hotfix instructions did not trigger navigation guard");

            equal(navigationRow().dataset.navigationSelected, "false",
                "Rejected navigation selected a stale invocation");

            equal(value("hotfixInput"), changedInstructions,
                "Rejected navigation discarded unsaved Hotfix instructions");

            equal(value("agentRawInput"), newerTarget,
                "Rejected navigation modified the Agent target");

            setEditor("hotfixInput", savedInstructions);

            navigate();

            verifyOutputSelection();
        }

        await check("Fix from Hotfix Tools executes edited replacement instructions", async () => {
            await verifyFix("tools", "tools original", "tools initial", "tools edited");
        });

        await check("Fix from Hotfix Grid executes edited replacement instructions", async () => {
            await verifyFix("grid", "grid original", "grid initial", "grid edited");
        });

        await check("Hotfix publishes partial repairs while reporting remaining Agent syntax errors", async () => {
            selectMode("agent");

            const target = "@agent-start\r\n~~:echo partial original\n@agent-end";
            const expected = target.replace("@agent-end", "@agent-end-broken");

            setEditor("agentRawInput", target);

            selectMode("hotfix");
            setEditor("hotfixInput", batch(
                replacement("@agent-end", "@agent-end-broken")
            ));

            $("runButton").click();

            await until(() => $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("agentRawInput") === expected,
                "Partial textual repair was not published");

            const output = value("outputText");

            assert(output.includes("Publication: applied"),
                "Partial repair did not report successful publication");

            assert(output.includes("Agent validation: invalid"),
                "Remaining Agent syntax errors were not reported");

            assert(output.includes("Agent syntax errors:"),
                "Publication output lacks diagnostic counts");

            equal(value("agentRawInput"), expected,
                "Syntax validation modified or rejected the correction");

            selectMode("agent");

            await until(() => $("inputDiagnostics").dataset.state === "error",
                "Published malformed Agent document lacks live diagnostics");

            equal(value("agentRawInput"), expected,
                "Switching to Agent modified the published document");
        });

        await check("Hotfix removes explicit Agent invalidation without executing Agent input", async () => {
            selectMode("agent");

            const marker = "@~~:" + "invalid";
            const target = [
                "@agent-start", "~~:echo repaired", "@agent-end", marker
            ].join("\n");

            setEditor("agentRawInput", target);

            assert($("runButton").disabled,
                "Explicit Agent invalidation did not block execution");

            selectMode("hotfix");

            const instructions = batch(replacement(marker, ""));

            setEditor("hotfixInput", instructions);

            const container = LineEditor.getContainer($("hotfixInput"));

            await until(() =>
                container.querySelectorAll(".syntax-agent-boundary").length === 2 &&
                container.querySelector(".syntax-agent-tool") &&
                container.querySelector(".syntax-replace-removed"),
                "Hotfix Raw protocol highlighting did not render");

            assert(!container.querySelector(".syntax-agent-invalid"),
                "Literal replacement marker was incorrectly highlighted as invalidation");

            equal(value("hotfixInput"), instructions,
                "Hotfix highlighting changed instruction source");

            $("runButton").click();

            const expected = target.replace(marker, "");

            await until(() => $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("agentRawInput") === expected,
                "Explicit invalidation repair did not publish");

            const output = value("outputText");

            assert(output.includes("Publication: applied"),
                "Invalidation repair publication was not reported");

            assert(output.includes("Agent validation: valid"),
                "Corrected Agent document did not validate");

            assert(output.includes("Agent invalidated: no"),
                "Publication reported stale invalidation");

            selectMode("agent");

            await until(() => $("inputDiagnostics").dataset.state === "valid",
                "Repaired Agent document did not receive valid diagnostics");

            assert(!$("runButton").disabled,
                "Explicitly repaired Agent document remained invalidated");

            equal(value("agentRawInput"), expected,
                "Invalidation repair altered unrelated source");
        });
        async function beginDelayedValidation(label) {
            selectMode("agent");

            const target = `@agent-start\r\n~~:echo ${label} original\n@agent-end`;
            const correctedLine = `~~:echo HOTFIX_DELAY_VALIDATION ${label}`;

            setEditor("agentRawInput", target);

            selectMode("hotfix");
            setEditor("hotfixInput", batch(
                replacement(`~~:echo ${label} original`, correctedLine)
            ));

            $("runButton").click();

            await until(() =>
                $("status").textContent === "Validating Agent correction..." &&
                !$("stopButton").disabled,
                "Hotfix did not enter delayed proposal validation");

            equal(value("agentRawInput"), target,
                "Proposal was published before validation completed");

            return target;
        }

        await check("Stop during proposal validation discards correction after worker settlement", async () => {
            const target = await beginDelayedValidation("cancel finalization");

            $("stopButton").click();

            await until(() =>
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: not-applied"),
                "Renderer did not settle cancelled proposal validation");

            equal(value("agentRawInput"), target,
                "Cancelled finalization modified Agent input");

            assert(value("outputText").includes("Execution: successful"),
                "Successful worker execution was incorrectly classified");

            assert(value("outputText").includes("Hotfix stopped"),
                "Finalization cancellation lacks an explicit diagnostic");

            // Allow the outstanding diagnostic response to arrive.
            await sleep(1700);

            equal(value("agentRawInput"), target,
                "Late validation response published a cancelled proposal");

            assert(value("outputText").includes("Publication: not-applied"),
                "Late validation response changed the publication result");
        });

        await check("Agent edits during proposal validation reject stale correction", async () => {
            const target = await beginDelayedValidation("stale finalization");
            const edited = target.replace("original", "concurrent edit");

            setEditor("agentRawInput", edited);

            await until(() =>
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: rejected"),
                "Stale validation proposal did not settle as rejected");

            equal(value("agentRawInput"), edited,
                "Finalization overwrote a newer Agent revision");

            assert(value("outputText").includes("Execution: successful"),
                "Publication rejection incorrectly changed execution outcome");

            assert(value("outputText").includes("Agent document changed"),
                "Stale proposal lacks revision rejection diagnostic");
        });
        await check("Hotfix validation deadline releases publication without accepting late diagnostics", async () => {
            const target = await beginDelayedValidation("validation deadline");
            const expected = target.replace(
                "~~:echo validation deadline original",
                "~~:echo HOTFIX_DELAY_VALIDATION validation deadline"
            );

            await until(() =>
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: applied"),
                "Validation deadline did not release Hotfix publication",
                8000);

            equal(value("agentRawInput"), expected,
                "Advisory validation timeout incorrectly prevented publication");

            const publishedOutput = value("outputText");

            assert(publishedOutput.includes("Agent validation: unavailable"),
                "Expired validation was incorrectly reported as successful");

            assert(publishedOutput.includes("5000 ms deadline"),
                "Validation timeout diagnostic missing");

            const revision = LineEditor.capture($("agentRawInput"));

            // The deliberately delayed diagnostic response must not
            // publish again or change the completed History/output.
            await sleep(1800);

            equal(value("outputText"), publishedOutput,
                "Late validation changed completed output");

            assert(LineEditor.matchesCapture($("agentRawInput"), revision),
                "Late validation modified the published Agent revision");

            equal(value("agentRawInput"), expected,
                "Late validation changed the corrected document");
        });

        async function verifyFailedStop(kind) {
            selectMode("agent");

            const target = `@agent-start\r\n~~:echo stop ${kind} original\n@agent-end`;

            setEditor("agentRawInput", target);
            selectMode("hotfix");

            setEditor("hotfixInput", batch(
                replacement(`~~:echo stop ${kind} original`, `~~:echo stop ${kind} corrected`),
                `~~:echo publication-window-stop-${kind}`
            ));

            $("runButton").click();

            await until(() =>
                !$("stopButton").disabled &&
                value("outputText").includes("========== END RUN ==========") &&
                !value("outputText").includes("HOTFIX PUBLICATION"),
                "Did not reach settled-worker publication window");

            equal(value("agentRawInput"), target,
                "Correction was published before completion notification");

            $("stopButton").click();

            await until(() =>
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: not-applied"),
                `Stop ${kind} did not preserve cancellation intent`);

            equal(value("agentRawInput"), target,
                `Stop ${kind} allowed cancelled publication`);

            assert(value("outputText").includes("Execution: successful"),
                "Settled worker execution was incorrectly classified");

            assert(value("outputText").includes("Hotfix stopped"),
                "Cancellation diagnostic missing after failed Stop IPC");

            assert($("status").textContent.includes("stopped"),
                "Workspace did not report completed cancellation");
        }

        await check("Rejected Stop IPC cannot revoke Hotfix cancellation", async () => {
            await verifyFailedStop("reject");
        });

        await check("Thrown Stop IPC error cannot revoke Hotfix cancellation", async () => {
            await verifyFailedStop("throw");
        });

        await check("Explicitly approved duplicate Hotfix creates one new attempt", async () => {
            selectMode("agent");

            const target = "@agent-start\r\n~~:echo duplicate approval target\n@agent-end";

            setEditor("agentRawInput", target);
            selectMode("hotfix");

            const instructions = batch(
                '~~:read path="agent-input" start=1 lines=1'
            );

            setEditor("hotfixInput", instructions);

            function newestHistoryId() {
                const ids = Array.from(
                    document.querySelectorAll("[data-history-load]"),
                    element => Number(element.dataset.historyLoad)
                );

                return Math.max(...ids);
            }

            const initialId = newestHistoryId();

            $("runButton").click();

            await until(() =>
                newestHistoryId() === initialId + 1 &&
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: unchanged"),
                "Initial read-only Hotfix did not complete");

            const firstId = newestHistoryId();
            const firstOutput = value("outputText");

            equal(value("hotfixInput"), "",
                "Successful read-only Fix did not clear instructions");

            equal($("agentMode").getAttribute("aria-pressed"), "true",
                "Successful read-only Fix did not return to Agent");

            selectMode("hotfix");
            setEditor("hotfixInput", instructions);

            $("runButton").click();

            await until(() => $("duplicateExecutionDialog").open,
                "Repeated read-only Hotfix did not require approval");

            equal(newestHistoryId(), firstId,
                "Duplicate preparation created an execution before approval");

            equal(value("outputText"), firstOutput,
                "Duplicate preparation cleared previous output");

            equal($("duplicateExecutionMatches").children.length, 1,
                "Duplicate dialog returned incorrect matching attempts");

            for (let i = 0; i < 3; i++) {
                $("runButton").dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }

            $("duplicateExecutionConfirm").click();

            await until(() =>
                !$("duplicateExecutionDialog").open &&
                newestHistoryId() === firstId + 1 &&
                $("stopButton").disabled &&
                !$("runButton").disabled &&
                value("outputText").includes("Publication: unchanged"),
                "Approved duplicate did not complete exactly once");

            equal(value("agentRawInput"), target,
                "Approved read-only duplicate modified the target");

            equal(value("hotfixInput"), "",
                "Approved duplicate did not clear its instructions");

            equal($("agentMode").getAttribute("aria-pressed"), "true",
                "Approved duplicate did not return to Agent");

            equal(document.querySelectorAll(
                '.history-entry[data-duplicate-match="true"]'
            ).length, 0, "Duplicate highlighting remained after approval");
        });
    } finally {
        window.confirm = originalConfirm;
    }

    return results;
}

module.exports = { verifyHotfixRenderedWorkspace };