const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");

module.exports = async function verifyMonitor(window, getStream) {
    async function evaluate(fn, ...args) {
        const description = fn.toString();
        const script = `(async () => {
            try {
                const value = await (${description})(...${JSON.stringify(args)});
                return { ok: true, value: value === undefined ? null : value };
            } catch (error) {
                return {
                    ok: false,
                    error: String(error?.stack ?? error)
                };
            }
        })()`;

        let response;

        try {
            response = await window.webContents.executeJavaScript(script);
        } catch (error) {
            throw new Error(
                `Renderer evaluation transport failed:\n${description}\n${error.stack ?? error}`,
                { cause: error }
            );
        }

        if (!response?.ok) {
            throw new Error(
                `Renderer evaluation failed:\n${description}\nArguments: ${JSON.stringify(args)}\n${response?.error ?? "Missing result"}`
            );
        }

        return response.value;
    }

    async function until(predicate, message, timeout = 5000) {
        const deadline = performance.now() + timeout;

        while (!(await predicate())) {
            if (performance.now() >= deadline) {
                const state = await evaluate(() => ({
                    headline: document.getElementById("executionMonitorHeadline").textContent,
                    status: document.getElementById("status").textContent,
                    hidden: document.getElementById("executionMonitor").hidden,
                    runDisabled: document.getElementById("runButton").disabled
                }));

                assert.fail(`${message}\n${JSON.stringify(state)}`);
            }

            await sleep(30);
        }
    }

    function getText(id) {
        return evaluate(id => document.getElementById(id).textContent, id);
    }

    async function waitHeadline(expected) {
        await until(async () =>
            (await getText("executionMonitorHeadline")) === expected,
            `Monitor headline did not become: ${expected}`);
    }

    function inspectSkipControls() {
        return evaluate(() => ({
            hidden: document.getElementById("executionMonitorActions").hidden,
            toolEnabled: !document.getElementById("executionSkipTool").disabled,
            sectionEnabled: !document.getElementById("executionSkipSection").disabled,
            expanded: document.getElementById("executionMonitor").open,
            message: document.getElementById("executionMonitorSkipStatus").textContent,
            messageHidden: document.getElementById("executionMonitorSkipStatus").hidden,
            error: document.getElementById("executionMonitorSkipStatus")
                .classList.contains("monitor-skip-error")
        }));
    }

    async function waitSkipControls(toolEnabled, sectionEnabled) {
        await until(async () => {
            const controls = await inspectSkipControls();

            return !controls.hidden &&
                controls.toolEnabled === toolEnabled &&
                controls.sectionEnabled === sectionEnabled;
        }, `Unexpected skip availability: ${toolEnabled}/${sectionEnabled}`);
    }

    function clickSkip(action) {
        return evaluate(action => {
            const id = action === "tool" ? "executionSkipTool" : "executionSkipSection";

            document.getElementById(id).click();

            return {
                toolDisabled: document.getElementById("executionSkipTool").disabled,
                sectionDisabled: document.getElementById("executionSkipSection").disabled
            };
        }, action);
    }

    async function waitSkipMessage(pattern) {
        await until(async () => {
            const controls = await inspectSkipControls();

            return !controls.messageHidden && pattern.test(controls.message);
        }, `Skip message did not match ${pattern}`);
    }

    async function start(mode) {
        const previous = getStream();

        await evaluate(mode => {
            document.getElementById(`${mode}Mode`).click();
        }, mode);

        await until(() => evaluate(mode =>
            document.getElementById(`${mode}Mode`).getAttribute("aria-pressed") === "true",
            mode), `Unable to enter ${mode} mode`);

        if (mode === "agent") {
            await evaluate(() => document.getElementById("rawInputMode").click());

            await until(() => evaluate(() =>
                document.getElementById("rawInputMode").getAttribute("aria-pressed") === "true"
            ), "Unable to enter Raw view");
        }

        await evaluate(mode => {
            const set = (id, value) => {
                const editor = document.getElementById(id);

                if (!editor) throw new Error(`Missing workspace editor: ${id}`);
                if (!window.LineEditor) throw new Error("LineEditor is unavailable.");

                window.LineEditor.setValue(editor, value);
                editor.dispatchEvent(new Event("input", { bubbles: true }));
            };

            set("inputPrefix", mode === "agent" ? "@agent-start" : "");
            set("inputSuffix", mode === "agent" ? "@agent-end" : "");

            if (mode === "agent") {
                set("agentRawInput", "~~:echo monitor-browser-probe-agent");
            } else {
                set("inputText", "Write-Output 'monitor-browser-probe-shell'");
            }
        }, mode);

        await until(() => evaluate(() =>
            !document.getElementById("runButton").disabled
        ), "Run button did not become enabled");

        await evaluate(() => document.getElementById("runButton").click());

        await until(() => getStream() && getStream() !== previous &&
            getStream().mode === mode, `Monitor fixture did not start in ${mode}`);

        return getStream();
    }

    function inspectGeometry() {
        return evaluate(() => {
            const monitor = document.getElementById("executionMonitor");
            const progress = document.getElementById("executionMonitorProgress");
            const toolbar = document.querySelector(".toolbar-bottom");
            const workspace = document.getElementById("workspace");

            const rect = monitor.getBoundingClientRect();
            const bar = progress.getBoundingClientRect();
            const toolButton = document.getElementById("executionSkipTool").getBoundingClientRect();
            const sectionButton = document.getElementById("executionSkipSection").getBoundingClientRect();
            const container = document.getElementById("executionMonitorContainer").getBoundingClientRect();

            function overlaps(a, b) {
                return a.left < b.right - 1 && a.right > b.left + 1 &&
                    a.top < b.bottom - 1 && a.bottom > b.top + 1;
            }

            const actionsHidden = document.getElementById("executionMonitorActions").hidden;

            return {
                containerBottom: container.bottom,
                actionsHidden,
                buttonsVisible: toolButton.width > 0 && toolButton.height > 0 &&
                    sectionButton.width > 0 && sectionButton.height > 0,
                buttonsInsideWindow: [toolButton, sectionButton].every(button =>
                    button.left >= 0 && button.right <= window.innerWidth + 1 &&
                    button.top >= toolbar.getBoundingClientRect().bottom - 1 &&
                    button.bottom <= workspace.getBoundingClientRect().top + 1),
                buttonsOverlap: overlaps(toolButton, sectionButton) ||
                    overlaps(toolButton, rect) || overlaps(sectionButton, rect),
                width: window.innerWidth,
                monitorLeft: rect.left,
                monitorRight: rect.right,
                monitorTop: rect.top,
                monitorBottom: rect.bottom,
                toolbarBottom: toolbar.getBoundingClientRect().bottom,
                workspaceTop: workspace.getBoundingClientRect().top,
                progressWidth: bar.width,
                progressHeight: bar.height
            };
        });
    }

    async function verifyGeometry(requireProgress = true) {
        const g = await inspectGeometry();

        assert.ok(g.monitorLeft >= 0, JSON.stringify(g));
        assert.ok(g.monitorRight <= g.width + 1, JSON.stringify(g));
        assert.ok(g.monitorTop >= g.toolbarBottom - 1, JSON.stringify(g));
        assert.ok(g.monitorBottom <= g.workspaceTop + 1, JSON.stringify(g));
        assert.ok(g.containerBottom <= g.workspaceTop + 1, JSON.stringify(g));

        if (!g.actionsHidden) {
            assert.ok(g.buttonsVisible, JSON.stringify(g));
            assert.ok(g.buttonsInsideWindow, JSON.stringify(g));
            assert.equal(g.buttonsOverlap, false, JSON.stringify(g));
        }

        if (requireProgress) {
            assert.ok(g.progressWidth > 0, "Collapsed progress bar is not visible.");
            assert.ok(g.progressHeight > 0, "Collapsed progress bar has zero height.");
        }
    }

    const originalSize = window.getSize();
    let agent = null;
    let shell = null;

    try {
        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").hidden
        ), true, "Monitor must be hidden when idle");

        agent = await start("agent");
        await waitHeadline("Tool 2/7 · exec");

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").open
        ), false, "Monitor must initially be collapsed");

        const progress = await evaluate(() => {
            const progress = document.getElementById("executionMonitorProgress");
            return { value: progress.value, max: progress.max, hidden: progress.hidden };
        });

        assert.deepEqual(progress, { value: 1, max: 7, hidden: false });
        await waitSkipControls(true, true);
        await verifyGeometry();

        await evaluate(() =>
            document.querySelector("#executionMonitor > summary").click()
        );

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").open
        ), true, "Monitor did not expand");

        assert.equal(await getText("executionMonitorSection"), "Monitor fixture section");
        assert.equal(await getText("executionMonitorInput"), "Open");
        assert.equal(await getText("executionMonitorDeadline"), "00:48 remaining");
        assert.equal(await getText("executionMonitorSettled"), "1 / 7");

        const initial = agent.snapshot;

        agent.setSnapshot({
            ...initial,
            elapsedMs: 50000,
            tool: { ...initial.tool, elapsedMs: 46000, silenceMs: 32000 },
            section: {
                ...initial.section,
                deadline: {
                    ...initial.section.deadline, paused: true, remainingMs: 12000
                }
            }
        });

        await until(async () =>
            (await getText("executionMonitorSecondary")) === "Silent 00:32",
            "Silence warning was not delivered through IPC");

        assert.match(await getText("executionMonitorWarning"),
            /computing or waiting for input/);

        assert.equal(await getText("executionMonitorDeadline"),
            "Paused · 00:12 remaining");

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").classList.contains("monitor-warning")
        ), true);

        // Verify narrow layouts with expanded details and a collapsed monitor.
        for (const width of [760, 520, 400]) {
            window.setSize(width, originalSize[1]);

            await sleep(100);
            await verifyGeometry();

            await evaluate(() =>
                document.querySelector("#executionMonitor > summary").click()
            );

            await verifyGeometry();

            await evaluate(() =>
                document.querySelector("#executionMonitor > summary").click()
            );
        }

        window.setSize(...originalSize);

        agent.setSnapshot({
            ...initial,
            inputState: "unavailable",
            counts: {
                ...initial.counts,
                started: 3, returned: 2, completed: 2, settled: 2
            },
            tool: {
                ...initial.tool, id: "agent-tool-3", ordinal: 3,
                name: "rg", preview: "Mesh", elapsedMs: 100,
                silenceMs: 100, hasOutput: false
            }
        });

        await waitHeadline("Tool 3/7 · rg");

        assert.equal(await getText("executionMonitorInput"), "Unavailable");
        assert.equal(await getText("executionMonitorSettled"), "2 / 7");
        assert.equal(await getText("executionMonitorActivity"), "No output yet · 00:00");

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitorWarning").hidden
        ), true, "Old tool's silence warning remained visible");

        // Delayed telemetry is distinct from the known silent-tool state.
        agent.holdNext();

        await until(() => agent.held, "Snapshot request was not held");

        const reads = agent.requests;

        await waitHeadline("Telemetry delayed");

        assert.equal(agent.requests, reads, "Monitor issued overlapping IPC requests");
        assert.match(await getText("executionMonitorWarning"), /activity is unknown/);

        agent.release();

        await waitHeadline("Tool 3/7 · rg");

        // Actual button clicks through the production preload bridge.
        // This tool is followed by a root guard in the same section.
        const rg = agent.snapshot;

        agent.setSnapshot({
            ...rg,
            skip: { tool: true, section: false }
        });

        await waitSkipControls(true, false);

        await clickSkip("section");

        assert.equal(agent.skipRequests.length, 0,
            "Disabled Skip section sent a request");

        // Skip controls remain available while the monitor is collapsed.
        await evaluate(() =>
            document.querySelector("#executionMonitor > summary").click()
        );

        assert.equal((await inspectSkipControls()).expanded, false);

        assert.deepEqual(await clickSkip("tool"), {
            toolDisabled: true, sectionDisabled: true
        });

        await until(() => agent.skipRequests.length === 1,
            "Skip tool did not reach Electron IPC");

        const expectedToolRequest = {
            action: "tool",
            runId: rg.runId,
            sectionId: rg.section.id,
            toolId: rg.tool.id
        };

        assert.deepEqual(agent.skipRequests[0], expectedToolRequest);

        await clickSkip("tool");
        await clickSkip("section");

        assert.equal(agent.skipRequests.length, 1,
            "Duplicate or conflicting skip request was sent");

        // A genuine rejection restores availability without expanding
        // the disclosure panel or losing the active operation identity.
        agent.respondSkip(0, {
            ok: false, error: "Fixture rejected skip."
        });

        await waitSkipMessage(/Fixture rejected skip/);
        await waitSkipControls(true, false);

        assert.equal((await inspectSkipControls()).error, true);
        assert.equal((await inspectSkipControls()).expanded, false);

        await clickSkip("tool");

        await until(() => agent.skipRequests.length === 2,
            "Skip retry did not reach IPC");

        assert.deepEqual(agent.skipRequests[1], expectedToolRequest);

        agent.respondSkip(1, { ok: true });

        await waitSkipMessage(/awaiting settlement/);

        // A poll of the old running snapshot must not re-enable Skip.
        await sleep(350);
        await waitSkipControls(false, false);

        agent.setSnapshot({
            ...rg,
            phase: "cancelling",
            inputState: "closed",
            skip: { tool: false, section: false },
            tool: { ...rg.tool, skipRequested: "tool" }
        });

        await waitHeadline("Skipping tool · Tool 3/7 · rg");

        const rootGuard = {
            ...rg,
            inputState: "unavailable",
            skip: { tool: false, section: false },
            counts: {
                ...rg.counts, started: 4, returned: 3,
                interrupted: 1, settled: 3
            },
            tool: {
                ...rg.tool, id: "agent-tool-4", ordinal: 4,
                name: "verify-root", skipRequested: null
            }
        };

        agent.setSnapshot(rootGuard);

        await waitHeadline("Tool 4/7 · verify-root");
        await waitSkipControls(false, false);

        assert.equal((await inspectSkipControls()).messageHidden, true);

        await clickSkip("tool");
        await clickSkip("section");

        assert.equal(agent.skipRequests.length, 2,
            "Active root guard permitted a skip request");

        const nextSection = {
            ...rootGuard,
            inputState: "open",
            skip: { tool: true, section: true },
            counts: {
                ...rootGuard.counts, started: 5, returned: 4,
                completed: 3, settled: 4
            },
            section: {
                ...rootGuard.section,
                id: "agent-section-2", title: "Next section"
            },
            tool: {
                ...rootGuard.tool, id: "agent-tool-5", ordinal: 5,
                name: "exec", preview: "Start-Sleep -Seconds 60"
            }
        };

        agent.setSnapshot(nextSection);

        await waitHeadline("Tool 5/7 · exec");
        await waitSkipControls(true, true);

        assert.deepEqual(await clickSkip("section"), {
            toolDisabled: true, sectionDisabled: true
        });

        await until(() => agent.skipRequests.length === 3,
            "Skip section did not reach Electron IPC");

        assert.deepEqual(agent.skipRequests[2], {
            action: "section",
            runId: nextSection.runId,
            sectionId: nextSection.section.id,
            toolId: nextSection.tool.id
        });

        // Simulate cancellation and settlement before the IPC response
        // reaches the renderer. The old acknowledgement must be ignored.
        agent.setSnapshot({
            ...nextSection,
            phase: "cancelling",
            inputState: "closed",
            skip: { tool: false, section: false },
            tool: { ...nextSection.tool, skipRequested: "section" }
        });

        await waitHeadline("Skipping section · Tool 5/7 · exec");
        await waitSkipControls(false, false);

        const recovery = {
            ...nextSection,
            counts: {
                ...nextSection.counts, started: 6, returned: 5,
                interrupted: 2, skipped: 1, settled: 6
            },
            section: {
                ...nextSection.section,
                id: "agent-section-3", title: "Recovery"
            },
            tool: {
                ...nextSection.tool, id: "agent-tool-7", ordinal: 7,
                skipRequested: null
            }
        };

        agent.setSnapshot(recovery);

        await waitHeadline("Tool 7/7 · exec");
        await waitSkipControls(true, true);

        agent.respondSkip(2, { ok: true });
        await sleep(350);

        const recovered = await inspectSkipControls();

        assert.equal(recovered.toolEnabled, true);
        assert.equal(recovered.sectionEnabled, true);
        assert.equal(recovered.messageHidden, true);
        assert.equal(recovered.error, false);
        assert.equal(recovered.expanded, false);

        await verifyGeometry();

        // Restore the expanded preference for the existing Shell test.
        await evaluate(() =>
            document.querySelector("#executionMonitor > summary").click()
        );

        agent.setSnapshot(null, true);
        await waitHeadline("Finishing execution");
        await waitSkipControls(false, false);

        agent.finish();

        await until(() => evaluate(() =>
            document.getElementById("executionMonitor").hidden &&
            !document.getElementById("runButton").disabled
        ), "Monitor remained visible after Agent exit");

        const finalReads = agent.requests;

        await sleep(600);

        assert.equal(agent.requests, finalReads, "Monitor continued polling after exit");

        shell = await start("shell");

        await waitHeadline("Shell execution");

        assert.equal((await inspectSkipControls()).hidden, true,
            "Shell exposed Agent skip controls");

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").open
        ), true, "Expanded state was not preserved across runs");

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitorProgress").hidden
        ), true, "Shell incorrectly displays Agent operation progress");

        assert.equal(await getText("executionMonitorDeadline"), "Not applicable");
        assert.equal(await getText("executionMonitorSettled"), "—");

        shell.holdNext();
        await until(() => shell.held, "Shell snapshot was not held");

        shell.finish();

        await until(() => evaluate(() =>
            document.getElementById("executionMonitor").hidden
        ), "Monitor remained visible after Shell exit");

        shell.release();
        await sleep(350);

        assert.equal(await evaluate(() =>
            document.getElementById("executionMonitor").hidden
        ), true, "Late snapshot revived the finished monitor");

        return ["Execution monitor and skip IPC, progress, layout, cancellation and late response isolation"];
    } finally {
        agent?.release();
        agent?.finish();
        shell?.release();
        shell?.finish();
        window.setSize(...originalSize);
    }
};