module.exports = async function verifyWorkspaceFind(browserWindow) {
    return browserWindow.webContents.executeJavaScript(`(${async function () {
        const $ = id => document.getElementById(id);
        const results = [];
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

        function selectMode(mode) {
            $(`${mode}Mode`).click();

            equal($(`${mode}Mode`).getAttribute("aria-pressed"), "true",
                `Could not select ${mode}`);
        }

        async function selectView(view) {
            $(`${view}InputMode`).click();

            await until(() =>
                $(`${view}InputMode`).getAttribute("aria-pressed") === "true",
                `Could not select ${view}`);
        }

        function key(element, key, options = {}) {
            element.dispatchEvent(new KeyboardEvent("keydown", {
                key, bubbles: true, cancelable: true, ...options
            }));
        }

        function selected(editor) {
            return editor.value.slice(editor.selectionStart, editor.selectionEnd);
        }

        async function search(text, expected) {
            query.value = text;
            query.dispatchEvent(new Event("input", { bubbles: true }));

            await until(() => counter.textContent === expected,
                `Find counter did not reach ${expected}`);
        }

        async function check(name, run) {
            await run();
            results.push(name);
        }

        function closeFind() {
            if (!panel.hidden) $("workspaceFindClose").click();
        }

        closeFind();
        selectMode("shell");

        setEditor("inputPrefix", "");
        setEditor("inputSuffix", "");

        await check("Find selects exact Shell matches and navigates without stealing query focus", async () => {
            const editor = $("inputText");
            const source = "alpha\r\nALPHA\nalpha";

            setEditor("inputText", source);

            window.WorkspaceLayout.revealPanel("inputPanel");

            editor.focus();
            key(editor, "f", { ctrlKey: true });

            assert(!panel.hidden, "Ctrl+F did not open Find");

            equal($("workspaceFindTarget").value, "input", "Incorrect Find target");
            equal(document.activeElement, query, "Find did not focus the query");

            $("workspaceFindCase").checked = false;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            await search("alpha", "1 of 3");

            equal(selected(editor), "alpha", "First match selection");
            equal(editor.selectionStart, 0, "First match offset");

            key(query, "Enter");

            equal(counter.textContent, "2 of 3", "Next match counter");
            equal(selected(editor), "ALPHA", "Second match selection");
            equal(editor.selectionStart, 6, "Second match offset");
            equal(document.activeElement, query, "Navigation stole Find focus");

            const active = window.LineEditor.getContainer(editor)
                .querySelector('.workspace-find-decoration mark[data-current="true"]');

            equal(active?.textContent, "ALPHA", "Current highlight");

            key(query, "Enter");
            key(query, "Enter");

            equal(counter.textContent, "1 of 3", "Next did not wrap");

            key(query, "Enter", { shiftKey: true });

            equal(counter.textContent, "3 of 3", "Previous did not wrap");
            equal(editor.selectionStart, 12, "Wrapped selection offset");

            equal(window.LineEditor.getValue(editor), source,
                "Find modified canonical Shell source");
        });

        await check("Find case sensitivity updates matches and Escape removes only Find decorations", async () => {
            const editor = $("inputText");

            $("workspaceFindCase").checked = true;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            equal(counter.textContent, "2 of 2", "Case toggle lost surviving occurrence");
            equal(editor.selectionStart, 12, "Case toggle changed surviving selection");

            key(query, "Enter");

            equal(counter.textContent, "1 of 2", "Case-sensitive navigation did not wrap");
            equal(selected(editor), "alpha", "Case-sensitive selection");
            equal(editor.selectionStart, 0, "Case-sensitive match offset");

            $("workspaceFindCase").checked = false;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            key(query, "Enter");

            equal(selected(editor), "ALPHA", "Could not select differently cased occurrence");

            $("workspaceFindCase").checked = true;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            equal(counter.textContent, "1 of 2", "Removed occurrence did not select its predecessor");
            equal(editor.selectionStart, 0, "Case toggle selected the wrong predecessor");

            key(query, "Escape");

            assert(panel.hidden, "Escape did not close Find");

            equal(document.activeElement, editor, "Escape did not restore editor focus");

            equal(document.querySelectorAll(".workspace-find-decoration").length, 0,
                "Find decorations survived close");

            equal(window.LineEditor.getValue(editor), "alpha\r\nALPHA\nalpha",
                "Closing Find modified the document");
        });

        await check("Find maps a multiline match across input regions", async () => {
            setEditor("inputPrefix", "header");
            setEditor("inputText", "body\r\nend");
            setEditor("inputSuffix", "");

            const editor = $("inputText");

            editor.focus();
            key(editor, "f", { ctrlKey: true });

            await search("header\nbody", "1 of 1");

            equal(selected($("inputPrefix")), "header",
                "Prefix match was not revealed");

            equal(selected(editor), "body", "Raw match was not revealed");

            equal(window.LineEditor.getValue($("inputPrefix")), "header",
                "Find modified prefix source");

            equal(window.LineEditor.getValue(editor), "body\r\nend",
                "Find normalized Raw source");

            closeFind();

            setEditor("inputPrefix", "");
        });

        await check("Find searches Agent Tools without switching until explicit navigation", async () => {
            selectMode("agent");

            const source = "@agent-start\r\n~~:echo canonical-needle\n@agent-end";

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
            setEditor("agentRawInput", source);

            await selectView("tools");

            $("workspaceFindButton").click();

            await search("canonical-needle", "1 of 1");

            equal($("toolsInputMode").getAttribute("aria-pressed"), "true",
                "Search unexpectedly switched Tools to Raw");

            key(query, "Enter");

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Explicit navigation did not reveal Raw");

            equal(selected($("agentRawInput")), "canonical-needle",
                "Incorrect Agent canonical selection");

            equal(window.LineEditor.getValue($("agentRawInput")), source,
                "Navigation changed canonical Agent source");

            closeFind();
        });

        await check("Find supports Hotfix Grid and preserves its exact instruction source", async () => {
            selectMode("hotfix");

            const source = "@hotfix-start\r\n~~:echo hotfix-needle\n@hotfix-end";

            setEditor("hotfixInput", source);
            await selectView("grid");

            $("workspaceFindButton").click();

            await search("hotfix-needle", "1 of 1");

            equal($("gridInputMode").getAttribute("aria-pressed"), "true",
                "Search unexpectedly switched Grid to Raw");

            key(query, "Enter");

            equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                "Hotfix navigation did not reveal Raw");

            equal(selected($("hotfixInput")), "hotfix-needle",
                "Incorrect Hotfix match selection");

            equal(window.LineEditor.getValue($("hotfixInput")), source,
                "Find changed exact Hotfix source");

            closeFind();
        });

        await check("Find selects displayed output and keeps it read-only", async () => {
            const editor = $("outputText");

            window.WorkspaceLayout.revealPanel("outputPanel");

            const source = editor.value;
            const needle = source.match(/\S+/u)?.[0];

            assert(needle, "Output fixture has no searchable content");

            editor.focus();
            key(editor, "f", { ctrlKey: true });

            equal($("workspaceFindTarget").value, "output",
                "Output shortcut selected the wrong target");

            query.value = needle;
            query.dispatchEvent(new Event("input", { bubbles: true }));

            await until(() => /^1 of \d/.test(counter.textContent),
                "Output search did not return matches");

            equal(selected(editor), needle, "Incorrect output selection");

            assert(editor.readOnly, "Output is not read-only");

            assert($("workspaceFindReplacementToggle").disabled,
                "Output exposed replacement controls");

            assert($("workspaceFindReplacementRow").hidden,
                "Output exposed replacement fields");

            equal(editor.value, source, "Find modified displayed output");

            closeFind();
        });

        async function openReplace(editor, needle, replacementText, expected) {
            closeFind();

            window.WorkspaceLayout.revealPanel("inputPanel");

            editor.focus();
            key(editor, "h", { ctrlKey: true });

            assert(!panel.hidden, "Ctrl+H did not open Find and Replace");

            equal($("workspaceFindTarget").value, "input",
                "Replace selected the wrong target");

            assert(!$("workspaceFindReplacementRow").hidden,
                "Replacement row is hidden");

            $("workspaceFindCase").checked = false;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            await search(needle, expected);

            $("workspaceFindReplacement").value = replacementText;

            assert(!$("workspaceFindReplace").disabled,
                "Replace current is unexpectedly disabled");
        }

        await check("Replace current edits one exact occurrence and advances to the next", async () => {
            selectMode("shell");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");

            const editor = $("inputText");
            const original = "old\r\nOLD\nold\rkeep";

            setEditor("inputText", original);

            await openReplace(editor, "old", "new", "1 of 3");

            const replacement = $("workspaceFindReplacement");

            replacement.focus();

            key(replacement, "Enter", { ctrlKey: true });

            equal(document.activeElement, replacement,
                "Ctrl+Enter stole replacement field focus");

            key(replacement, "Enter", { ctrlKey: true, repeat: true });

            equal(window.LineEditor.getValue(editor), "new\r\nOLD\nold\rkeep",
                "Replace current changed unrelated source");

            equal(counter.textContent, "1 of 2",
                "Incorrect match count after replacement");

            equal(selected(editor), "OLD",
                "Replace current did not select the next occurrence");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(editor), "new\r\nnew\nold\rkeep",
                "Second replacement edited the wrong occurrence");

            closeFind();

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "new\r\nOLD\nold\rkeep",
                "Undo did not restore the second occurrence");

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), original,
                "Undo did not restore the original exact source");

            key(editor, "y", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "new\r\nOLD\nold\rkeep",
                "Redo did not restore the first replacement");
        });

        await check("Replace all is one exact undoable edit and preserves mixed endings", async () => {
            const editor = $("inputText");
            const original = "token\r\nTOKEN\ntoken\rend";

            setEditor("inputText", original);

            await openReplace(editor, "token", "$&", "1 of 3");

            $("workspaceFindReplaceAll").click();

            equal(window.LineEditor.getValue(editor), "$&\r\n$&\n$&\rend",
                "Replace all interpreted replacement expressions or normalized endings");

            equal(counter.textContent, "0 matches",
                "Replace all left old matches");

            closeFind();

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), original,
                "One undo did not restore all occurrences");

            key(editor, "y", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "$&\r\n$&\n$&\rend",
                "One redo did not restore all replacements");
        });

        await check("Identical replacement advances without modifying source revision", async () => {
            const editor = $("inputText");
            const source = "same\r\nsame";

            setEditor("inputText", source);

            await openReplace(editor, "same", "same", "1 of 2");

            const before = window.LineEditor.capture(editor);

            $("workspaceFindReplace").click();

            equal(counter.textContent, "2 of 2",
                "Identical replacement did not advance");

            equal(window.LineEditor.getValue(editor), source,
                "Identical replacement changed source");

            assert(window.LineEditor.matchesCapture(editor, before),
                "Identical replacement created an editor revision");

            closeFind();
        });

        await check("Replace all across independent regions rejects without partial edits", async () => {
            const editor = $("inputText");

            setEditor("inputPrefix", "old prefix");
            setEditor("inputText", "old body\r\n");
            setEditor("inputSuffix", "old suffix");

            await openReplace(editor, "old", "new", "1 of 3");

            const before = ["inputPrefix", "inputText", "inputSuffix"].map(id =>
                window.LineEditor.capture($(id))
            );

            $("workspaceFindReplaceAll").click();

            assert(/multiple independent input regions/.test($("workspaceFindMessage").textContent),
                "Multi-region rejection was not reported");

            ["inputPrefix", "inputText", "inputSuffix"].forEach((id, index) => {
                assert(window.LineEditor.matchesCapture($(id), before[index]),
                    `Rejected Replace all modified ${id}`);
            });

            closeFind();

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
        });

        await check("Prefix replacement preserves the body and can be undone in the correct editor", async () => {
            const editor = $("inputText");
            const prefix = $("inputPrefix");

            setEditor("inputPrefix", "prefix-token");
            setEditor("inputText", "unchanged\r\nbody");
            setEditor("inputSuffix", "");

            await openReplace(editor, "prefix-token", "new-prefix", "1 of 1");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(prefix), "new-prefix",
                "Prefix replacement did not update its editor");

            equal(window.LineEditor.getValue(editor), "unchanged\r\nbody",
                "Prefix replacement modified Raw");

            closeFind();

            equal(document.activeElement, prefix,
                "Closing Find did not focus the modified editor");

            key(prefix, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(prefix), "prefix-token",
                "Prefix undo did not restore the exact fragment");

            setEditor("inputPrefix", "");
        });

        await check("Replacement refuses a stale occurrence after source changes", async () => {
            const editor = $("inputText");

            setEditor("inputText", "old old");

            await openReplace(editor, "old", "new", "1 of 2");

            // Change the source and click before the scheduled Find refresh.
            // The replacement must not silently target the new occurrence.
            setEditor("inputText", "shifted old");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(editor), "shifted old",
                "Stale replacement modified newer input");

            assert(/Document or search changed/.test($("workspaceFindMessage").textContent),
                "Stale replacement was not reported");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(editor), "shifted new",
                "Reviewed replacement was not applied");

            closeFind();
        });

        await check("Replacement from Agent Tools and Hotfix Grid synchronizes to Raw with undo", async () => {
            for (const fixture of [
                { mode: "agent", view: "tools", editor: "agentRawInput",
                    source: "@agent-start\r\n~~:echo old-token\n@agent-end" },
                { mode: "hotfix", view: "grid", editor: "hotfixInput",
                    source: "@hotfix-start\r\n~~:echo old-token\n@hotfix-end" }
            ]) {
                selectMode(fixture.mode);

                const editor = $(fixture.editor);

                setEditor(fixture.editor, fixture.source);

                await selectView(fixture.view);

                $("workspaceFindButton").click();

                equal($("workspaceFindTarget").value, "input",
                    "Rendered fixture selected a different search target");

                $("workspaceFindReplacementToggle").click();

                await search("old-token", "1 of 1");

                $("workspaceFindReplacement").value = "new-token";

                equal($(`${fixture.view}InputMode`).getAttribute("aria-pressed"), "true",
                    "Opening replacement unexpectedly switched to Raw");

                $("workspaceFindReplace").click();

                equal($("rawInputMode").getAttribute("aria-pressed"), "true",
                    "Successful replacement did not synchronize to Raw");

                equal(window.LineEditor.getValue(editor),
                    fixture.source.replace("old-token", "new-token"),
                    "Rendered replacement changed unrelated source");

                closeFind();

                key(editor, "z", { ctrlKey: true });

                equal(window.LineEditor.getValue(editor), fixture.source,
                    "Rendered replacement did not support exact undo");
            }
        });

        await check("Explicit region scope supports isolated Replace all and exact undo", async () => {
            selectMode("shell");

            const editor = $("inputText");
            const scope = $("workspaceFindScope");

            setEditor("inputPrefix", "old prefix");
            setEditor("inputText", "old\r\nOLD\nbody");
            setEditor("inputSuffix", "old suffix");

            await openReplace(editor, "old", "new", "1 of 4");

            equal(scope.value, "document", "Unexpected default scope");

            function selectScope(value) {
                scope.value = value;
                scope.dispatchEvent(new Event("change", { bubbles: true }));
            }

            selectScope("prefix");

            equal(counter.textContent, "1 of 1", "Incorrect prefix scope count");
            equal(selected($("inputPrefix")), "old", "Incorrect prefix selection");

            selectScope("suffix");

            equal(counter.textContent, "1 of 1", "Incorrect suffix scope count");
            equal(selected($("inputSuffix")), "old", "Incorrect suffix selection");

            selectScope("raw");

            equal(counter.textContent, "1 of 2", "Incorrect Raw scope count");
            equal(selected(editor), "old", "Incorrect Raw selection");

            $("workspaceFindReplaceAll").click();

            equal(window.LineEditor.getValue(editor), "new\r\nnew\nbody",
                "Scoped Replace all failed");

            equal(window.LineEditor.getValue($("inputPrefix")), "old prefix",
                "Scoped replacement modified prefix");

            equal(window.LineEditor.getValue($("inputSuffix")), "old suffix",
                "Scoped replacement modified suffix");

            equal(counter.textContent, "0 matches", "Incorrect scoped result count");

            selectScope("document");

            equal(counter.textContent, "1 of 2",
                "Entire-input scope did not include unchanged fragments");

            closeFind();

            equal(document.activeElement, editor,
                "Find did not restore the modified editor");

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "old\r\nOLD\nbody",
                "One undo did not restore scoped Replace all");

            setEditor("inputPrefix", "");
            setEditor("inputSuffix", "");
        });

        await check("Input scopes cannot expose nonexistent Hotfix regions or output replacement", async () => {
            selectMode("shell");

            const editor = $("inputText");

            setEditor("inputText", "scope-token");

            await openReplace(editor, "scope-token", "new", "1 of 1");

            const scope = $("workspaceFindScope");

            scope.value = "prefix";
            scope.dispatchEvent(new Event("change", { bubbles: true }));

            equal(counter.textContent, "0 matches", "Empty prefix produced matches");

            selectMode("hotfix");

            setEditor("hotfixInput", "@hotfix-start\n~~:echo scope-token\n@hotfix-end");

            await until(() =>
                scope.value === "document" && counter.textContent === "1 of 1",
                "Hotfix did not reset the unsupported scope");

            assert(scope.querySelector('[value="prefix"]').disabled,
                "Hotfix exposed prefix scope");

            assert(scope.querySelector('[value="suffix"]').disabled,
                "Hotfix exposed suffix scope");

            const target = $("workspaceFindTarget");

            target.value = "output";
            target.dispatchEvent(new Event("change", { bubbles: true }));

            assert(scope.hidden && scope.disabled,
                "Output exposed input scope selection");

            assert($("workspaceFindReplacementRow").hidden,
                "Output exposed replacement fields");

            target.value = "input";
            target.dispatchEvent(new Event("change", { bubbles: true }));

            assert(!scope.hidden && !scope.disabled,
                "Input scope was not restored");

            closeFind();

            selectMode("shell");
        });

        async function openOutputReplace(id, region, needle, replacementText, expected) {
            closeFind();

            window.WorkspaceLayout.revealOutputRegion(region);

            const editor = $(id);

            editor.focus();
            key(editor, "h", { ctrlKey: true });

            assert(!panel.hidden, "Ctrl+H did not open output fragment replacement");

            equal($("workspaceFindTarget").value, `output-${region}`,
                "Ctrl+H selected the wrong fragment");

            assert($("workspaceFindScope").hidden,
                "An isolated output fragment exposed input scopes");

            assert(!$("workspaceFindReplacementRow").hidden,
                "Output fragment replacement row is hidden");

            $("workspaceFindCase").checked = false;
            $("workspaceFindCase").dispatchEvent(new Event("change"));

            await search(needle, expected);

            $("workspaceFindReplacement").value = replacementText;

            assert(!$("workspaceFindReplace").disabled,
                "Output fragment Replace current is disabled");

            return editor;
        }

        await check("Output prefix supports Find, Ctrl+Enter and exact undo without modifying execution output", async () => {
            selectMode("shell");

            const original = "old\r\nOLD\nold\rkeep";

            setEditor("beforeOutput", original);
            setEditor("afterOutput", "old suffix");

            const executionOutput = $("outputText").value;

            window.WorkspaceLayout.revealOutputRegion("prefix");

            const editor = $("beforeOutput");

            editor.focus();
            key(editor, "f", { ctrlKey: true });

            equal($("workspaceFindTarget").value, "output-prefix",
                "Ctrl+F did not select Prefix output");

            await search("old", "1 of 3");

            equal(selected(editor), "old", "Prefix output was not selected");

            key(query, "Enter");

            equal(selected(editor), "OLD", "Prefix output navigation failed");

            closeFind();

            await openOutputReplace("beforeOutput", "prefix", "old", "new", "1 of 3");

            const replacement = $("workspaceFindReplacement");

            replacement.focus();
            key(replacement, "Enter", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "new\r\nOLD\nold\rkeep",
                "Prefix output replacement changed unrelated text");

            equal(selected(editor), "OLD",
                "Prefix output replacement did not advance");

            equal(window.LineEditor.getValue($("afterOutput")), "old suffix",
                "Prefix replacement modified suffix");

            equal($("outputText").value, executionOutput,
                "Prefix replacement modified execution output");

            closeFind();

            equal(document.activeElement, editor, "Find did not restore prefix focus");

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), original,
                "Prefix output undo was not exact");

            key(editor, "y", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "new\r\nOLD\nold\rkeep",
                "Prefix output redo was not exact");
        });

        await check("Output suffix Replace all is isolated and does not switch Agent Tools to Raw", async () => {
            selectMode("agent");

            const inputSource = "@agent-start\r\n~~:echo unchanged\n@agent-end";
            const original = "token\r\nTOKEN\ntoken";

            setEditor("agentRawInput", inputSource);
            setEditor("beforeOutput", "token prefix");
            setEditor("afterOutput", original);

            await selectView("tools");

            const executionOutput = $("outputText").value;

            const editor = await openOutputReplace(
                "afterOutput", "suffix", "token", "$&", "1 of 3"
            );

            $("workspaceFindReplaceAll").click();

            equal(window.LineEditor.getValue(editor), "$&\r\n$&\n$&",
                "Suffix output replacement normalized text or expanded expressions");

            equal(counter.textContent, "0 matches",
                "Suffix output match count was not refreshed");

            equal($("toolsInputMode").getAttribute("aria-pressed"), "true",
                "Output replacement unexpectedly changed the input representation");

            equal(window.LineEditor.getValue($("beforeOutput")), "token prefix",
                "Suffix replacement modified prefix");

            equal(window.LineEditor.getValue($("agentRawInput")), inputSource,
                "Output replacement modified Agent input");

            equal($("outputText").value, executionOutput,
                "Output replacement modified execution output");

            closeFind();

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), original,
                "One undo did not restore all suffix replacements");

            await selectView("raw");
        });

        await check("Output fragment replacement rejects stale matches and supports complete deletion", async () => {
            selectMode("hotfix");

            setEditor("beforeOutput", "old old");
            setEditor("afterOutput", "unchanged suffix");

            const executionOutput = $("outputText").value;

            const editor = await openOutputReplace(
                "beforeOutput", "prefix", "old", "", "1 of 2"
            );

            setEditor("beforeOutput", "old");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(editor), "old",
                "Stale output replacement was applied");

            assert(/Document or search changed/.test($("workspaceFindMessage").textContent),
                "Stale output replacement rejection was not reported");

            $("workspaceFindReplace").click();

            equal(window.LineEditor.getValue(editor), "",
                "Complete output fragment deletion failed");

            equal(window.LineEditor.getValue($("afterOutput")), "unchanged suffix",
                "Hotfix prefix replacement modified suffix");

            equal($("outputText").value, executionOutput,
                "Hotfix fragment replacement modified execution output");

            closeFind();

            key(editor, "z", { ctrlKey: true });

            equal(window.LineEditor.getValue(editor), "old",
                "Undo did not restore a completely deleted output fragment");

            setEditor("beforeOutput", "");
            setEditor("afterOutput", "");

            selectMode("shell");

            setEditor("beforeOutput", "");
            setEditor("afterOutput", "");
        });

        return results;
    }} )()`);
};