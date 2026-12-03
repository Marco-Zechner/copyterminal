module.exports = async function verifyWorkspaceFindStreaming(browserWindow, getStream) {
    const results = [];

    function run(step, data = null) {
        return browserWindow.webContents.executeJavaScript(`(${async function (step, data) {
            const $ = id => document.getElementById(id);
            const panel = $("workspaceFindPanel");
            const query = $("workspaceFindQuery");
            const counter = $("workspaceFindCount");

            function assert(value, message) {
                if (!value) throw new Error(message);
            }

            function equal(actual, expected, message) {
                if (actual !== expected) {
                    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
                }
            }

            async function until(predicate, message) {
                const deadline = Date.now() + 8000;

                while (Date.now() < deadline) {
                    if (predicate()) return;

                    await new Promise(resolve => setTimeout(resolve, 25));
                }

                throw new Error(message);
            }

            function setEditor(id, text) {
                const editor = $(id);

                window.LineEditor.setValue(editor, text);
                editor.dispatchEvent(new Event("input", { bubbles: true }));
            }

            function key(element, key, options = {}) {
                element.dispatchEvent(new KeyboardEvent("keydown", {
                    key, bubbles: true, cancelable: true, ...options
                }));
            }

            function selected(editor) {
                return editor.value.slice(editor.selectionStart, editor.selectionEnd);
            }

            function closeFind() {
                if (!panel.hidden) $("workspaceFindClose").click();
            }

            async function search(text, expected) {
                query.value = text;
                query.dispatchEvent(new Event("input", { bubbles: true }));

                await until(() => counter.textContent === expected,
                    `Find counter did not reach ${expected}`);
            }

            function currentHighlight(editor) {
                return window.LineEditor.getContainer(editor)
                    .querySelector('.workspace-find-decoration mark[data-current="true"]');
            }

            return step({
                $, panel, query, counter, assert, equal, until, setEditor,
                key, selected, closeFind, search, currentHighlight
            }, data);
        }})(${step.toString()}, ${JSON.stringify(data)})`);
    }

    async function check(name, step) {
        await step();
        results.push(name);
    }

    const source = "@agent-start\r\n~~:echo workspace-find-stream-fixture\n@agent-end";

    const needle = "FIND_STREAM_MATCH";
    let stream = null;

    await check("Find replacement locks during execution without changing the running document", async () => {
        await run(async ({ $, panel, assert, equal, until, setEditor, key, closeFind, search }, source) => {
            closeFind();

            $("agentMode").click();

            equal($("agentMode").getAttribute("aria-pressed"), "true",
                "Could not select Agent mode");

            $("rawInputMode").click();

            await until(() =>
                $("rawInputMode").getAttribute("aria-pressed") === "true",
                "Could not select Raw");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("agentRawInput", source);

            const editor = $("agentRawInput");

            window.WorkspaceLayout.revealPanel("inputPanel");

            editor.focus();
            key(editor, "h", { ctrlKey: true });

            assert(!panel.hidden, "Ctrl+H did not open replacement");

            await search("workspace-find-stream-fixture", "1 of 1");

            $("workspaceFindReplacement").value = "unexpected replacement";

            assert(!$("workspaceFindReplace").disabled,
                "Replace current was disabled before execution");

            assert(!$("workspaceFindReplaceAll").disabled,
                "Replace all was disabled before execution");

            $("runButton").click();

            await until(() => !$("stopButton").disabled,
                "Streaming fixture did not enter execution");

            await until(() =>
                $("workspaceFindReplace").disabled &&
                $("workspaceFindReplaceAll").disabled,
                "Replacement controls remained enabled during execution");

            // Explicitly dispatch an event to exercise the handler guard
            // independently of the browser's disabled-button behavior.
            $("workspaceFindReplace").dispatchEvent(new MouseEvent("click", {
                bubbles: true, cancelable: true
            }));

            $("workspaceFindReplaceAll").dispatchEvent(new MouseEvent("click", {
                bubbles: true, cancelable: true
            }));

            equal(window.LineEditor.getValue(editor), source,
                "A locked replacement modified the execution source");

            assert(/workspace is busy/i.test($("workspaceFindMessage").textContent),
                "Execution lock was not explained");

            $("rawOutputMode").click();

            const output = $("outputText");

            window.WorkspaceLayout.revealPanel("outputPanel");

            output.focus();
            key(output, "f", { ctrlKey: true });

            equal($("workspaceFindTarget").value, "output",
                "Output search unavailable during execution");

            await search("FIND_STREAM_MATCH", "0 matches");

            assert($("workspaceFindReplacementToggle").disabled,
                "Output exposed replacement controls");
        }, source);

        const deadline = Date.now() + 8000;

        while (Date.now() < deadline && !stream) {
            stream = getStream();

            if (!stream) await new Promise(resolve => setTimeout(resolve, 25));
        }

        if (!stream) throw new Error("Controlled streaming fixture was not started.");
    });

    await check("Streaming Find preserves the selected occurrence and query focus", async () => {
        const first = [
            `${needle}\r\n`,
            `${needle}\r\n`,
            ...Array.from({ length: 100 }, (_, index) =>
                `Find fixture filler ${index}\r\n`)
        ].join("");

        stream.sendOutput(first, { processedText: first });

        const before = await run(async ({ $, query, counter, assert, equal, until, key, selected, currentHighlight }) => {
            const output = $("outputText");

            await until(() => counter.textContent === "1 of 2",
                "First streaming chunk was not searchable");

            query.focus();
            key(query, "Enter");

            equal(counter.textContent, "2 of 2",
                "Could not navigate to the second streaming occurrence");

            equal(selected(output), "FIND_STREAM_MATCH",
                "Streaming match selection was incorrect");

            equal(document.activeElement, query,
                "Navigation stole Find focus");

            equal(currentHighlight(output)?.textContent, "FIND_STREAM_MATCH",
                "Current streaming match was not decorated");

            return {
                start: output.selectionStart,
                end: output.selectionEnd,
                top: output.scrollTop,
                left: output.scrollLeft
            };
        });

        const nextRaw = `\r\n${needle}\r\n`;
        const nextProcessed = `\r\n${needle}\r\n${needle}\r\n`;

        stream.sendOutput(nextRaw, { processedText: nextProcessed });

        await run(async ({ $, query, counter, equal, until, selected, currentHighlight }, before) => {
            const output = $("outputText");

            await until(() => counter.textContent === "2 of 3",
                "Streaming refresh lost the active occurrence");

            equal(output.selectionStart, before.start,
                "Streaming refresh changed selection start");

            equal(output.selectionEnd, before.end,
                "Streaming refresh changed selection end");

            equal(selected(output), "FIND_STREAM_MATCH",
                "Streaming refresh changed selected text");

            equal(output.scrollTop, before.top,
                "Streaming refresh jumped vertically");

            equal(output.scrollLeft, before.left,
                "Streaming refresh jumped horizontally");

            equal(document.activeElement, query,
                "Streaming refresh stole query focus");

            equal(currentHighlight(output)?.textContent, "FIND_STREAM_MATCH",
                "Streaming refresh lost the current highlight");
        }, before);
    });

    await check("Switching output representations refreshes Find without reusing obsolete ranges", async () => {
        await run(async ({ $, query, counter, assert, equal, until, key, selected, currentHighlight }) => {
            const output = $("outputText");

            $("processedOutputMode").click();

            await until(() => counter.textContent === "1 of 4",
                "Processed output did not obtain its own matching set");

            equal($("workspaceFindTarget").options[1].textContent,
                "Processed output", "Incorrect search target label");

            assert(output.readOnly,
                "Processed output is not read-only");

            assert($("workspaceFindReplacementRow").hidden,
                "Processed output exposed replacement fields");

            const processedSource = output.value;

            const marks = window.LineEditor.getContainer(output)
                .querySelectorAll(".workspace-find-decoration mark");

            equal(marks.length, 4,
                "Processed output contains obsolete or missing decorations");

            query.focus();
            key(query, "Enter");

            equal(counter.textContent, "2 of 4",
                "Processed output navigation failed");

            equal(selected(output), "FIND_STREAM_MATCH",
                "Processed output selected an incorrect range");

            equal(output.value, processedSource,
                "Find modified Processed output");

            $("rawOutputMode").click();

            await until(() => counter.textContent === "1 of 3",
                "Returning to Raw reused the Processed match set");

            equal($("workspaceFindTarget").options[1].textContent,
                "Raw output", "Incorrect Raw search label");

            equal(window.LineEditor.getContainer(output)
                .querySelectorAll(".workspace-find-decoration mark").length, 3,
                "Raw output contains obsolete decorations");

            equal(currentHighlight(output)?.textContent, "FIND_STREAM_MATCH",
                "Raw output lost its current match");
        });
    });

    await check("Finishing execution restores input replacement while preserving the original source", async () => {
        stream.finishOutput();

        await run(async ({ $, panel, assert, equal, until, key, closeFind, search }, source) => {
            await until(() => $("stopButton").disabled,
                "Controlled streaming execution did not finish");

            closeFind();

            const editor = $("agentRawInput");

            equal(window.LineEditor.getValue(editor), source,
                "Streaming search changed the completed execution source");

            window.WorkspaceLayout.revealPanel("inputPanel");

            editor.focus();
            key(editor, "h", { ctrlKey: true });

            assert(!panel.hidden, "Replacement could not reopen after execution");

            await search("workspace-find-stream-fixture", "1 of 1");

            assert(!$("workspaceFindReplace").disabled,
                "Replace current stayed locked after execution");

            assert(!$("workspaceFindReplaceAll").disabled,
                "Replace all stayed locked after execution");

            closeFind();
        }, source);
    });

    await check("Replacement confirmation survives scheduled refreshes and clears when options change", async () => {
        await run(async ({ $, assert, equal, until, setEditor, key, closeFind, search }) => {
            $("shellMode").click();

            equal($("shellMode").getAttribute("aria-pressed"), "true",
                "Could not select Shell mode");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("inputText", "old\r\nold");

            const editor = $("inputText");

            window.WorkspaceLayout.revealPanel("inputPanel");

            editor.focus();
            key(editor, "h", { ctrlKey: true });

            await search("old", "1 of 2");

            const replacement = $("workspaceFindReplacement");
            const message = $("workspaceFindMessage");

            replacement.value = "new";
            replacement.dispatchEvent(new Event("input", { bubbles: true }));

            $("workspaceFindReplaceAll").click();

            equal(window.LineEditor.getValue(editor), "new\r\nnew",
                "Feedback fixture replacement failed");

            assert(/Replaced 2 of 2 occurrences/.test(message.textContent),
                "Replacement confirmation was missing");

            // Request a normal document refresh without changing source.
            editor.dispatchEvent(new Event("input", { bubbles: true }));

            await new Promise(resolve =>
                setTimeout(resolve, window.WorkspaceFindPanel.REFRESH_MS * 3));

            assert(/Replaced 2 of 2 occurrences/.test(message.textContent),
                "Scheduled refresh erased replacement confirmation");

            replacement.value = "different";
            replacement.dispatchEvent(new Event("input", { bubbles: true }));

            assert(!/Replaced 2 of 2 occurrences/.test(message.textContent),
                "Changing replacement options retained obsolete feedback");

            closeFind();
        });
    });

    return results;
};