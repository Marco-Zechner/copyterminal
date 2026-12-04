const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createElement(tagName) {
    return {
        tagName,
        className: "",
        children: [],
        dataset: {},
        style: {},
        textContent: "",
        title: "",
        scrollTop: 0,
        scrollHeight: 0,

        append(...children) {
            this.children.push(...children);
        },

        replaceChildren(...children) {
            this.children = children;
        },

        listeners: {},

        addEventListener(name, callback) {
            this.listeners[name] = callback;
        }
    };
}

function fixture() {
    const list = createElement("div");

    const window = {
        AgentProtocol: { INVOCATION_PREFIX: "~~:" },
        OutputModel: require("../ui/output-model"),
        AgentExecutionIdentity: require("../agent/execution-identity"),
        HistoryNavigation: require("../ui/history-navigation")
    };

    const document = {
        getElementById: id => id === "historyList" ? list : null,
        createElement
    };

    const source = fs.readFileSync(path.join(__dirname, "../ui/history.js"), "utf8");

    vm.runInNewContext(source, { window, document });

    return { list, history: window.RunHistory };
}

function findAll(element, className) {
    const result = [];

    function visit(node) {
        if (node.className.split(/\s+/).includes(className)) result.push(node);

        for (const child of node.children) visit(child);
    }

    visit(element);

    return result;
}

function result(overrides = {}) {
    return {
        framework: "node",
        format: "spec",
        completion: "complete",
        outcome: "passed",
        passed: 5,
        failed: 0,
        skipped: 1,
        total: 6,
        suites: null,
        durationMs: 1250,
        ...overrides
    };
}

function startAgent(history) {
    history.start({
        mode: "agent",
        input: [
            { type: "section", args: { title: "Verification" } },
            { type: "exec", value: "node --test" },
            { type: "exec", value: "git diff --check" }
        ]
    });

    history.handleEvent({
        event: "section-start",
        sectionId: "agent-section-1",
        title: "Verification"
    });
}

function startTool(history, toolId = "agent-tool-1") {
    history.handleEvent({
        event: "tool-start",
        sectionId: "agent-section-1",
        toolId
    });
}

function finishTool(history, capture, status = "done", toolId = "agent-tool-1") {
    history.handleEvent({
        event: "tool-end",
        sectionId: "agent-section-1",
        toolId,
        status,
        testResults: capture
    });
}

function clickNavigation(list, element) {
    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-navigate]" ? element : null
        }
    });
}

test("Tool History labels include argument previews without modifying retained source", () => {
    const { history, list } = fixture();

    const longValue = "Long payload ".repeat(1000);

    const input = [
        { type: "echo", value: "Identical message" },
        { type: "echo", value: "Different message" },
        { type: "echo", value: longValue },
        { type: "pwsh", value: "Write-Output 1\r\nWrite-Output 2" }
    ];

    history.start({ mode: "agent", input });
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [first, second, third, fourth] = entry.sections[0].children;

    assert.equal(first.title, "~~:echo Identical message");
    assert.equal(second.title, "~~:echo Different message");

    assert.ok(third.title.startsWith("~~:echo Long payload"));
    assert.ok(third.title.endsWith("…"));
    assert.ok(third.title.length <= 130);

    assert.equal(fourth.title, "~~:pwsh Write-Output 1 Write-Output 2");

    assert.equal(entry.input[2].value, longValue);
    assert.equal(entry.input[3].value, input[3].value);

    assert.notEqual(first.id, second.id);
});

test("Progress rows dispatch their exact execution and invocation without loading history", () => {
    const { history, list } = fixture();

    let loaded = 0;
    const navigated = [];

    history.init(() => loaded++, (entry, node) => {
        navigated.push({ entry, node });
        return true;
    });

    startAgent(history);

    const rows = findAll(list, "history-section-row");

    assert.equal(rows.length, 3);

    const first = rows.find(row => row.dataset.historyNode === "agent-tool-1");
    const second = rows.find(row => row.dataset.historyNode === "agent-tool-2");

    assert.ok(first);
    assert.ok(second);
    assert.equal(first.tagName, "button");
    assert.equal(first.dataset.historyNavigate, second.dataset.historyNavigate);

    clickNavigation(list, first);
    clickNavigation(list, second);

    assert.equal(loaded, 0);
    assert.equal(navigated.length, 2);

    assert.equal(navigated[0].node.id, "agent-tool-1");
    assert.equal(navigated[1].node.id, "agent-tool-2");

    assert.equal(navigated[0].entry.id, navigated[1].entry.id);

    assert.equal(second.dataset.navigationSelected, "true");
});

test("Navigation callbacks receive independent retained snapshots", () => {
    const { history, list } = fixture();

    const navigated = [];

    history.init(() => {}, (entry, node) => {
        navigated.push(node.title);
        node.title = "Changed by callback";
        return true;
    });

    startAgent(history);

    const row = findAll(list, "history-section-row")
        .find(item => item.dataset.historyNode === "agent-tool-1");

    clickNavigation(list, row);
    clickNavigation(list, row);

    assert.equal(navigated.length, 2);
    assert.equal(navigated[0], navigated[1]);
    assert.notEqual(navigated[1], "Changed by callback");
});

test("Rejected navigation does not select or load a history entry", () => {
    const { history, list } = fixture();

    let loaded = 0;
    let attempted = 0;

    history.init(() => loaded++, () => {
        attempted++;
        return false;
    });

    startAgent(history);

    const row = findAll(list, "history-section-row")
        .find(item => item.dataset.historyNode === "agent-tool-1");

    clickNavigation(list, row);

    assert.equal(attempted, 1);
    assert.equal(loaded, 0);
    assert.equal(row.dataset.navigationSelected, "false");
});

test("Test summary navigation resolves to the originating tool", () => {
    const { history, list } = fixture();

    let selected;

    history.init(() => {}, (entry, node) => {
        selected = { entry, node };
        return true;
    });

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [result(), result()],
        droppedResults: 0
    });

    const summaries = findAll(list, "history-test-summary");

    assert.equal(summaries.length, 2);

    for (const summary of summaries) {
        assert.equal(summary.tagName, "button");
        assert.equal(summary.dataset.historyNode, "agent-tool-1");

        clickNavigation(list, summary);

        assert.ok(selected);
        assert.equal(selected.node.id, "agent-tool-1");
    }
});

test("Evicted runs and invalid invocation identities cannot dispatch navigation", () => {
    const { history, list } = fixture();

    let navigated = 0;

    history.init(() => {}, () => {
        navigated++;
        return true;
    });

    startAgent(history);

    const old = findAll(list, "history-section-row")
        .find(item => item.dataset.historyNode === "agent-tool-1");

    history.finish({ code: 0, signal: null });

    for (let index = 0; index < 5; index++) {
        startAgent(history);
        history.finish({ code: 0, signal: null });
    }

    clickNavigation(list, old);

    assert.equal(navigated, 0);

    const current = findAll(list, "history-section-row")
        .find(item => item.dataset.historyNode === "agent-tool-1");

    clickNavigation(list, {
        dataset: {
            historyNavigate: current.dataset.historyNavigate,
            historyNode: "nonexistent"
        }
    });

    assert.equal(navigated, 0);

    clickNavigation(list, current);

    assert.equal(navigated, 1);
});

test("Starting a run returns its stable retained history identity", () => {
    const { history, list } = fixture();

    const input = [{ type: "echo", value: "Same" }];

    const first = history.start({ mode: "agent", input });

    history.finish({ code: 0, signal: null });

    const second = history.start({ mode: "agent", input });

    assert.ok(Number.isSafeInteger(first));
    assert.ok(Number.isSafeInteger(second));
    assert.notEqual(first, second);

    const row = findAll(list, "history-section-row")
        .find(item => item.dataset.historyNode === "agent-tool-1");

    assert.equal(Number(row.dataset.historyNavigate), second);
});

function loadRetainedEntry(history, list) {
    let loaded;

    history.init(entry => { loaded = entry; });

    const [button] = findAll(list, "history-load");

    assert.ok(button);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.ok(loaded);

    return loaded;
}

function outputOwner(toolId = null, sectionId = "agent-section-1") {
    return { outputOwner: { sectionId, toolId } };
}

function rangeValues(entry, node, view) {
    const source = entry[`${view}Output`];
    const ranges = node[`${view}OutputRanges`];

    let previousEnd = 0;

    // History arrays originate from the isolated renderer VM.
    // Construct the result in the test's own JavaScript context
    // so strict equality checks compare equivalent prototypes.
    return Array.from(ranges, range => {
        assert.ok(Number.isSafeInteger(range.start));
        assert.ok(Number.isSafeInteger(range.end));
        assert.ok(range.start >= previousEnd);
        assert.ok(range.end > range.start);
        assert.ok(range.end <= source.length);

        previousEnd = range.end;

        return source.slice(range.start, range.end);
    });
}

test("History retains independent physical output ranges for repeated tools", () => {
    const { history, list } = fixture();

    startAgent(history);

    history.appendOutput("User prefix\r\n", "ui");

    startTool(history, "agent-tool-1");

    history.appendOutput("Same 😀\r", "agent", "", outputOwner("agent-tool-1"));
    history.appendOutput("\n", "agent", "", outputOwner("agent-tool-1"));

    finishTool(history, null, "done", "agent-tool-1");

    startTool(history, "agent-tool-2");

    history.appendOutput("Same 😀\r\n", "agent", "", outputOwner("agent-tool-2"));

    finishTool(history, null, "done", "agent-tool-2");

    // Both tools have finished before their processed frames arrive.
    history.appendOutput("", "agent", "Same 😀\n", outputOwner("agent-tool-1"));
    history.appendOutput("", "agent", "Same 😀\n", outputOwner("agent-tool-2"));

    history.appendOutput("Section summary\r\n", "agent", "Section summary\r\n", outputOwner());

    history.handleEvent({ event: "section-end", sectionId: "agent-section-1", status: "done" });

    history.appendOutput("User suffix\r\n", "ui");
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [section] = entry.sections;
    const [first, second] = section.children;

    assert.equal(entry.rawOutput, "User prefix\r\nSame 😀\r\nSame 😀\r\nSection summary\r\nUser suffix\r\n");
    assert.equal(entry.processedOutput, "User prefix\r\nSame 😀\nSame 😀\nSection summary\r\nUser suffix\r\n");

    assert.equal(first.rawOutputRanges.length, 1);
    assert.equal(second.rawOutputRanges.length, 1);
    assert.equal(first.processedOutputRanges.length, 1);
    assert.equal(second.processedOutputRanges.length, 1);

    assert.equal(first.rawOutputRanges[0].start, "User prefix\r\n".length);
    assert.equal(second.rawOutputRanges[0].start, first.rawOutputRanges[0].end);

    assert.equal(second.processedOutputRanges[0].start, first.processedOutputRanges[0].end);
    assert.notEqual(second.rawOutputRanges[0].start, second.processedOutputRanges[0].start);

    for (const tool of [first, second]) {
        assert.deepEqual(rangeValues(entry, tool, "raw"), ["Same 😀\r\n"]);
        assert.deepEqual(rangeValues(entry, tool, "processed"), ["Same 😀\n"]);
    }

    assert.deepEqual(rangeValues(entry, section, "raw"),
        ["Same 😀\r\nSame 😀\r\nSection summary\r\n"]);

    assert.deepEqual(rangeValues(entry, section, "processed"),
        ["Same 😀\nSame 😀\nSection summary\r\n"]);
});

test("Shell heading ranges retain exact offsets across split CRLF and final partial lines", () => {
    const { history, list } = fixture();

    const source = "Write-Output '=== First ==='\r\nWrite-Output '=== Second ==='";
    const entryId = history.start({
        runtimeProfile: require("../shell/runtime-metadata").describePlatform("win32"),
        mode: "shell", input: source, effectiveSource: source
    });

    history.appendOutput("User prefix\r\n", "ui");

    history.appendOutput("Unclassified\r\n=== First", "processed");
    history.appendOutput(" ===\r", "processed");
    history.appendOutput("\nFirst result 😀\r\n", "processed");

    history.appendOutput("=== Second ===\r\nFinal partial", "processed");

    // The UI footer must not become part of the unfinished Shell line.
    history.appendOutput("\r\nRun footer\r\n", "ui");

    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [first, second] = entry.sections;

    for (const view of ["raw", "processed"]) {
        assert.deepEqual(rangeValues(entry, first, view),
            ["=== First ===\r\nFirst result 😀\r\n"]);

        assert.deepEqual(rangeValues(entry, second, view),
            ["=== Second ===\r\nFinal partial"]);

        assert.deepEqual(rangeValues(entry, entry.shellNavigation, view), [
            "Unclassified\r\n=== First ===\r\nFirst result 😀\r\n=== Second ===\r\nFinal partial"
        ]);

        const selected = history.getOutputTarget(entryId, second.id,
            view, entry[`${view}Output`].length);

        assert.equal(selected.kind, "exact");
        assert.equal(selected.ranges[0].start, second[`${view}OutputRanges`][0].start);
    }
});

test("Bash History uses actual output headings without PowerShell source planning", () => {
    const { history, list } = fixture();
    const { describePlatform } = require("../shell/runtime-metadata");
    const source = "printf '%s\\n' '=== Never printed ==='";
    const output = "=== Actual heading ===\nFirst line\n=== Actual heading ===\nSecond line\n";

    history.start({
        mode: "shell", input: source, effectiveSource: source,
        runtimeProfile: describePlatform("linux")
    });

    history.appendOutput(output, "processed");
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);

    assert.equal(entry.workspaceLabel, "Bash");
    assert.equal(entry.shellNavigation.title, "Bash execution");
    assert.equal(entry.shellPlan.length, 0);
    assert.deepEqual(Array.from(entry.sections, section => section.title),
        ["Actual heading", "Actual heading"]);
    assert.ok(entry.sections.every(section => section.status === "done"));
    assert.equal(entry.rawOutput, output);
    assert.equal(entry.processedOutput, output);
    assert.equal(entry.status, "done");
});

test("Shell run-level ranges exclude diagnostics and generated UI output", () => {
    const { history, list } = fixture();

    const entryId = history.start({
        mode: "shell", input: "Write-Output 1"
    });

    history.appendOutput("Prefix\r\n", "ui");
    history.appendOutput("First\r\n", "processed");
    history.appendOutput('{"notice":"example"}\r\n', "diagnostic", "");
    history.appendOutput("Unowned\r\n", "ui");
    history.appendOutput("Second\r\n", "processed");
    history.appendOutput("Suffix\r\n", "ui");

    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const run = entry.shellNavigation;

    assert.equal(entry.sections.length, 0);

    for (const view of ["raw", "processed"]) {
        assert.deepEqual(rangeValues(entry, run, view),
            ["First\r\n", "Second\r\n"]);

        assert.equal(history.getOutputTarget(entryId, run.id,
            view, entry[`${view}Output`].length).kind, "whole-shell");
    }
});

test("Shell test summaries and execution statistics navigate to the whole script", () => {
    const { history, list } = fixture();

    const navigated = [];

    history.init(() => {}, (entry, node) => {
        navigated.push({ entry, node });
        return true;
    });

    const entryId = history.start({
        mode: "shell", input: "node --test",
        effectiveSource: "node --test"
    });

    history.appendOutput("Tests complete\r\n", "processed");

    history.finish({
        code: 0, signal: null,
        testResults: { results: [result()], droppedResults: 0 }
    });

    const [summary] = findAll(list, "history-test-summary");
    const [statistics] = findAll(list, "history-summary");

    assert.ok(summary);
    assert.ok(statistics);

    assert.equal(summary.tagName, "button");
    assert.equal(statistics.tagName, "button");
    assert.equal(summary.dataset.historyNode, statistics.dataset.historyNode);

    clickNavigation(list, summary);
    clickNavigation(list, statistics);

    assert.equal(navigated.length, 2);

    for (const { entry, node } of navigated) {
        assert.equal(entry.id, entryId);
        assert.equal(node.kind, "shell-run");
        assert.equal(node.id, entry.shellNavigation.id);
        assert.deepEqual(rangeValues(entry, node, "raw"), ["Tests complete\r\n"]);
    }
});

test("Nested PowerShell rows navigate without claiming independent transformed ranges", () => {
    const { history, list } = fixture();

    let selected;

    history.init(() => {}, (entry, node) => {
        selected = { entry, node };
        return true;
    });

    const entryId = history.start({
        mode: "agent",
        input: [{ type: "pwsh", value: "example" }]
    });

    const owner = outputOwner("agent-tool-1", "agent-section-0");

    history.handleEvent({ event: "section-start", sectionId: "agent-section-0" });

    history.handleEvent({
        event: "tool-start", sectionId: "agent-section-0", toolId: "agent-tool-1"
    });

    history.appendOutput("=== Heading ===\r", "processed", "", owner);
    history.appendOutput("\nNested result\r\n", "processed", "", owner);

    history.appendOutput("", "agent", "Compressed result\r\n", owner);

    history.handleEvent({
        event: "tool-end", toolId: "agent-tool-1", status: "done"
    });

    history.handleEvent({
        event: "section-end", sectionId: "agent-section-0", status: "done"
    });

    history.finish({ code: 0, signal: null });

    const rows = findAll(list, "history-section-row");

    const nested = rows.find(row =>
        row.dataset.historyNode
        && !row.dataset.historyNode.startsWith("agent-tool-")
        && !row.dataset.historyNode.startsWith("agent-section-"));

    assert.ok(nested);

    clickNavigation(list, nested);

    assert.ok(selected);

    const target = history.getOutputTarget(entryId, selected.node.id,
        "processed", selected.entry.processedOutput.length);

    assert.equal(target.kind, "parent-tool");

    assert.equal(selected.entry.processedOutput.slice(
        target.ranges[0].start, target.ranges[0].end
    ), "Compressed result\r\n");
});

test("Actual generated footer and policy markers remain independently navigable", async () => {
    const { history, list } = fixture();
    const { run } = require("../agent/modules/text/processor");
    const { success, failure } = require("../agent/tools/tool-result");

    const input = [
        { type: "section", args: { title: "First omitted", maxOutputChars: 0 } },
        { type: "echo", value: "First" },
        { type: "section", args: { title: "Second omitted", maxOutputChars: 0 } },
        { type: "echo", value: "Second" },
        { type: "section", args: { title: "Failure", error: "stop", maxOutputChars: 4096 } },
        { type: "echo", value: "Ordinary policy-like text" },
        { type: "echo", value: "Fail" },
        { type: "echo", value: "Skipped" }
    ];

    const entryId = history.start({ mode: "agent", input });

    history.appendOutput("User prefix\r\n", "ui");

    const literalPolicy = "[Error policy] stop: skipping remaining operations.\r\n";
    const echoPositions = [1, 3, 5, 6, 7];
    let echoIndex = 0;

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input, cwd: process.cwd(),
            tools: {
                echo: {
                    run: () => {
                        const value = input[echoPositions[echoIndex++]].value;

                        if (value === "Fail") return failure("Intentional failure");

                        return success(value === "Ordinary policy-like text"
                            ? literalPolicy : value + "\r\n");
                    }
                }
            },
            onOutput(text, metadata) {
                if (metadata?.event) {
                    history.handleEvent(metadata);
                    return;
                }

                history.appendOutput(text, metadata?.stream,
                    metadata?.processedText ?? text, metadata);
            },
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    history.appendOutput("User suffix\r\n", "ui");
    history.finish(exit);

    const entry = loadRetainedEntry(history, list);
    const [first, second, failedSection] = entry.sections;

    assert.equal(exit.code, 1);

    for (const [section, index] of [[first, 1], [second, 2]]) {
        const tool = section.children[0];

        assert.equal(tool.processedOutputRanges.length, 0);

        for (const node of [section, tool]) {
            const target = history.getOutputTarget(entryId, node.id,
                "processed", entry.processedOutput.length);

            assert.equal(target.kind, "omission-footer");
            assert.equal(target.ranges.length, 1);

            const text = entry.processedOutput.slice(
                target.ranges[0].start, target.ranges[0].end
            );

            assert.match(text, new RegExp(`^Limited output \\(agent-section-${index}\\):`));
            assert.ok(text.endsWith("\r\n"));
        }
    }

    const skipped = failedSection.children.at(-1);

    assert.equal(skipped.status, "skipped");

    for (const view of ["raw", "processed"]) {
        const source = entry[`${view}Output`];

        const target = history.getOutputTarget(entryId, skipped.id, view, source.length);

        assert.equal(target.kind, "skip-policy");
        assert.equal(target.ranges.length, 1);

        const selected = target.ranges[0];

        assert.equal(source.slice(selected.start, selected.end), literalPolicy);

        // Identical user-produced text precedes the authoritative
        // generated policy line. It must not be selected instead.
        assert.ok(source.indexOf(literalPolicy) < selected.start);
        assert.equal(selected.start, source.lastIndexOf(literalPolicy));
    }
});

test("Section-only output remains distinguishable from its children's results", () => {
    const { history, list } = fixture();

    startAgent(history);

    history.appendOutput("Section header\r\n", "agent", "Section header\r\n", outputOwner());

    startTool(history);

    history.appendOutput("Tool result\r\n", "agent", "", outputOwner("agent-tool-1"));
    finishTool(history, null);

    history.appendOutput("", "agent", "…", outputOwner());

    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [section] = entry.sections;

    assert.deepEqual(
        Array.from(section.rawSectionOutputRanges, range =>
            entry.rawOutput.slice(range.start, range.end)),
        ["Section header\r\n"]
    );

    assert.deepEqual(
        Array.from(section.processedSectionOutputRanges, range =>
            entry.processedOutput.slice(range.start, range.end)),
        ["Section header\r\n…"]
    );

    assert.deepEqual(rangeValues(entry, section.children[0], "raw"),
        ["Tool result\r\n"]);

    assert.equal(section.children[0].processedOutputRanges.length, 0);
});

test("History never merges ownership ranges across unrelated output", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    history.appendOutput("First\n", "agent", "First\n", outputOwner("agent-tool-1"));
    history.appendOutput("Unowned\n", "ui");

    history.appendOutput("Second\n", "agent", "Second\n", outputOwner("agent-tool-1"));

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [section] = entry.sections;
    const [tool] = section.children;

    for (const node of [section, tool]) {
        assert.deepEqual(rangeValues(entry, node, "raw"), ["First\n", "Second\n"]);
        assert.deepEqual(rangeValues(entry, node, "processed"), ["First\n", "Second\n"]);
    }

    assert.equal(entry.rawOutput, "First\nUnowned\nSecond\n");
});

test("Omitted and skipped tools do not receive invented processed output ranges", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history, "agent-tool-1");

    history.appendOutput("Omitted result\n", "agent", "", outputOwner("agent-tool-1"));

    finishTool(history, null, "done", "agent-tool-1");
    finishTool(history, null, "skipped", "agent-tool-2");

    history.appendOutput("", "agent", "…", {
        ...outputOwner(),
        processedSpans: [{ start: 0, end: 1, kind: "truncation" }]
    });

    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [section] = entry.sections;
    const [omitted, skipped] = section.children;

    assert.deepEqual(rangeValues(entry, omitted, "raw"), ["Omitted result\n"]);
    assert.equal(omitted.processedOutputRanges.length, 0);

    assert.equal(skipped.rawOutputRanges.length, 0);
    assert.equal(skipped.processedOutputRanges.length, 0);

    assert.deepEqual(rangeValues(entry, section, "processed"), ["…"]);
    assert.equal(entry.processedOutput, "…");
});

test("Invalid and unrelated owner identities never create misleading output ranges", () => {
    const { history, list } = fixture();

    history.start({
        mode: "agent",
        input: [
            { type: "section", args: { title: "First" } },
            { type: "echo", value: "First" },
            { type: "section", args: { title: "Second" } },
            { type: "echo", value: "Second" }
        ]
    });

    const invalid = [
        null,
        {},
        { sectionId: "missing", toolId: "agent-tool-1" },
        { sectionId: "agent-section-1", toolId: "missing" },
        { sectionId: "agent-section-2", toolId: "agent-tool-1" },
        { sectionId: "agent-tool-1", toolId: null },
        { sectionId: "agent-section-1", toolId: "agent-section-1" },
        { sectionId: "agent-section-1", toolId: 1 },
        { sectionId: "agent-section-1" }
    ];

    for (let index = 0; index < invalid.length; index++) {
        const text = `Unmapped ${index}\r\n`;

        history.appendOutput(text, "agent", text, { outputOwner: invalid[index] });
    }

    history.appendOutput("Correct\n", "agent", "Correct\n", outputOwner("agent-tool-2", "agent-section-2"));

    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [first, second] = entry.sections;

    assert.equal(first.rawOutputRanges.length, 0);
    assert.equal(first.processedOutputRanges.length, 0);

    assert.equal(first.children[0].rawOutputRanges.length, 0);
    assert.equal(first.children[0].processedOutputRanges.length, 0);

    assert.deepEqual(rangeValues(entry, second, "raw"), ["Correct\n"]);
    assert.deepEqual(rangeValues(entry, second.children[0], "processed"), ["Correct\n"]);

    assert.ok(entry.rawOutput.startsWith("Unmapped 0\r\n"));
    assert.ok(entry.rawOutput.endsWith("Correct\n"));
});

test("Output navigation ranges survive the highlighting size limit", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    const chunk = "x".repeat(10000) + "\r\n";
    const count = 100;

    for (let index = 0; index < count; index++) {
        history.appendOutput(chunk, "agent", "", outputOwner("agent-tool-1"));
    }

    history.appendOutput("", "agent", "Short result\n", {
        ...outputOwner("agent-tool-1"),
        processedSpans: null
    });

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [tool] = entry.sections[0].children;

    assert.equal(entry.rawOutputSpans, null);
    assert.equal(entry.processedOutputSpans, null);

    assert.equal(entry.rawOutput.length, chunk.length * count);
    assert.equal(tool.rawOutputRanges.length, 1);
    assert.equal(tool.processedOutputRanges.length, 1);

    assert.equal(tool.rawOutputRanges[0].start, 0);
    assert.equal(tool.rawOutputRanges[0].end, chunk.length * count);

    assert.deepEqual(rangeValues(entry, tool, "processed"), ["Short result\n"]);

    assert.ok(rangeValues(entry, tool, "raw")[0] === chunk.repeat(count));
});

test("Diagnostics never occupy human-readable navigation offsets", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    history.appendOutput('{"notice":"example"}\r\n', "diagnostic", "", outputOwner("agent-tool-1"));

    history.appendOutput("Visible result\n", "agent", "Visible result\n", outputOwner("agent-tool-1"));

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    const entry = loadRetainedEntry(history, list);
    const [tool] = entry.sections[0].children;

    assert.equal(entry.rawOutput, "Visible result\n");
    assert.equal(entry.processedOutput, "Visible result\n");

    assert.equal(tool.rawOutputRanges[0].start, 0);
    assert.equal(tool.processedOutputRanges[0].start, 0);

    assert.deepEqual(rangeValues(entry, tool, "raw"), ["Visible result\n"]);
    assert.deepEqual(rangeValues(entry, tool, "processed"), ["Visible result\n"]);
});

test("Loading history copies output ranges and later executions cannot mutate them", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    history.appendOutput("Original\n", "agent", "Original\n", outputOwner("agent-tool-1"));

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    const original = loadRetainedEntry(history, list);
    const originalTool = original.sections[0].children[0];

    originalTool.rawOutputRanges[0].start = 99;
    originalTool.processedOutputRanges[0].end = 99;

    const retained = loadRetainedEntry(history, list);
    const retainedTool = retained.sections[0].children[0];

    assert.deepEqual(rangeValues(retained, retainedTool, "raw"), ["Original\n"]);
    assert.deepEqual(rangeValues(retained, retainedTool, "processed"), ["Original\n"]);

    startAgent(history);
    startTool(history);

    history.appendOutput("New execution\n", "agent", "New execution\n", outputOwner("agent-tool-1"));

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    assert.deepEqual(rangeValues(retained, retainedTool, "raw"), ["Original\n"]);
    assert.deepEqual(rangeValues(retained, retainedTool, "processed"), ["Original\n"]);
});

test("Actual backend ownership reaches the retained history model after tool completion", async () => {
    const { history, list } = fixture();

    const { run } = require("../agent/modules/text/processor");
    const { success } = require("../agent/tools/tool-result");

    const input = [
        { type: "section", args: { title: "Repeated", maxOutputChars: 100 } },
        { type: "echo", value: "Same" },
        { type: "echo", value: "Same" }
    ];

    history.start({ mode: "agent", input });

    history.appendOutput("User prefix\r\n", "ui");

    const completedTools = new Set();
    let delayedOutputObserved = false;

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input,
            cwd: process.cwd(),
            tools: {
                echo: { run: () => success("Same\r\n") }
            },
            onOutput(text, metadata) {
                if (metadata?.event) {
                    if (metadata.event === "tool-end") {
                        completedTools.add(metadata.toolId);
                    }

                    history.handleEvent(metadata);
                    return;
                }

                const owner = metadata?.outputOwner;

                if (metadata?.processedText && owner?.toolId
                    && completedTools.has(owner.toolId)) {
                    delayedOutputObserved = true;
                }

                history.appendOutput(text, metadata?.stream, metadata?.processedText ?? text, metadata);
            },
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    history.appendOutput("User suffix\r\n", "ui");

    history.finish(exit);

    const entry = loadRetainedEntry(history, list);
    const [section] = entry.sections;
    const [first, second] = section.children;

    assert.equal(exit.code, 0);
    assert.equal(delayedOutputObserved, true);

    assert.equal(first.id, "agent-tool-1");
    assert.equal(second.id, "agent-tool-2");

    assert.equal(first.status, "done");
    assert.equal(second.status, "done");

    for (const view of ["raw", "processed"]) {
        assert.deepEqual(rangeValues(entry, first, view), ["Same\r\n"]);
        assert.deepEqual(rangeValues(entry, second, view), ["Same\r\n"]);
        assert.deepEqual(rangeValues(entry, section, view), ["Same\r\nSame\r\n"]);

        assert.notEqual(first[`${view}OutputRanges`][0].start,
            second[`${view}OutputRanges`][0].start);

        assert.ok(entry[`${view}Output`].startsWith("User prefix\r\n"));
        assert.ok(entry[`${view}Output`].endsWith("User suffix\r\n"));
    }
});

test("Repeated Agent tools retain independent original source ranges in history", () => {
    const { history, list } = fixture();

    const prefix = "@agent-start\r\n";
    const command = "~~:echo Same";
    const directive = '~~:section title="Next"';
    const source = prefix + command + "\r\n" + directive + "\r\n"
        + command + "\r\n@agent-end";

    const first = source.indexOf(command);
    const second = source.lastIndexOf(command);
    const section = source.indexOf(directive);

    const input = [
        { type: "text", value: prefix, sourceStart: 0, sourceEnd: prefix.length },
        { type: "echo", value: "Same", sourceStart: first, sourceEnd: first + command.length },
        { type: "section", args: { title: "Next" }, sourceStart: section, sourceEnd: section + directive.length },
        { type: "echo", value: "Same", sourceStart: second, sourceEnd: second + command.length },
        { type: "text", value: "\r\n@agent-end" }
    ];

    let loaded;

    history.init(entry => { loaded = entry; });

    history.start({
        mode: "agent",
        input,
        effectiveSource: source,
        inputSource: { prefix: "", raw: source, suffix: "" }
    });

    history.handleEvent({ event: "section-start", sectionId: "agent-section-0" });
    history.handleEvent({ event: "tool-start", toolId: "agent-tool-1" });
    history.handleEvent({ event: "tool-end", toolId: "agent-tool-1", status: "failed" });
    history.handleEvent({ event: "section-end", sectionId: "agent-section-0", status: "failed" });
    history.handleEvent({ event: "tool-end", toolId: "agent-tool-2", status: "skipped" });

    // History must retain the original input snapshot, even if the
    // caller subsequently changes its own module objects.
    input[1].sourceStart = 0;
    input[1].value = "Changed";

    history.finish({ code: 1, signal: null });

    const [button] = findAll(list, "history-load");

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.ok(loaded);

    const [implicit, explicit] = loaded.sections;
    const firstTool = implicit.children[0];
    const secondTool = explicit.children[0];

    assert.equal(implicit.moduleIndex, null);
    assert.equal(implicit.inputRange, null);

    assert.equal(explicit.moduleIndex, 2);
    assert.equal(explicit.inputRange.start, section);
    assert.equal(explicit.inputRange.end, section + directive.length);

    assert.equal(firstTool.id, "agent-tool-1");
    assert.equal(firstTool.moduleIndex, 1);
    assert.equal(firstTool.status, "failed");
    assert.equal(firstTool.inputRange.start, first);
    assert.equal(firstTool.inputRange.end, first + command.length);

    assert.equal(secondTool.id, "agent-tool-2");
    assert.equal(secondTool.moduleIndex, 3);
    assert.equal(secondTool.status, "skipped");
    assert.equal(secondTool.inputRange.start, second);
    assert.equal(secondTool.inputRange.end, second + command.length);

    assert.equal(loaded.input[1].value, "Same");

    assert.equal(loaded.effectiveSource.slice(
        firstTool.inputRange.start, firstTool.inputRange.end
    ), command);

    assert.equal(loaded.effectiveSource.slice(
        secondTool.inputRange.start, secondTool.inputRange.end
    ), command);
});

test("History restores exact independent output text and semantic metadata", () => {
    const { history, list } = fixture();

    let loaded;

    history.init(entry => { loaded = entry; });

    startAgent(history);
    startTool(history);

    history.appendOutput("Header\r\n", "agent", "", {
        kind: "structural"
    });

    history.appendOutput("const value = 42;\r\n", "agent", "", {
        outputLanguage: "file:js"
    });

    history.appendOutput("", "agent", "Header\r\nconst value = 42;\r\n", {
        processedSpans: [
            { start: 0, end: 8, kind: "structural" },
            { start: 8, end: 27, kind: "code", language: "file:js" }
        ]
    });

    history.appendOutput("diagnostic-only", "diagnostic", "", {
        kind: "error"
    });

    history.appendOutput("", "agent", "…", {
        processedSpans: [
            { start: 0, end: 1, kind: "truncation" }
        ]
    });

    finishTool(history, null);
    history.finish({ code: 0, signal: null });

    const [button] = findAll(list, "history-load");

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.ok(loaded);

    assert.equal(loaded.rawOutput, "Header\r\nconst value = 42;\r\n");
    assert.equal(loaded.processedOutput, loaded.rawOutput + "…");

    assert.deepEqual(JSON.parse(JSON.stringify(loaded.rawOutputSpans)), [
        { start: 0, end: 8, kind: "structural" },
        { start: 8, end: 27, kind: "code", language: "file:js" }
    ]);

    assert.deepEqual(JSON.parse(JSON.stringify(loaded.processedOutputSpans)), [
        { start: 0, end: 8, kind: "structural" },
        { start: 8, end: 27, kind: "code", language: "file:js" },
        { start: 27, end: 28, kind: "truncation" }
    ]);
});

test("History retains complete output when decoration metadata exceeds its limit", () => {
    const { history, list } = fixture();

    let loaded;

    history.init(entry => { loaded = entry; });

    history.start({
        mode: "shell",
        input: "Example",
        outputView: "processed"
    });

    const text = "x".repeat(200001);

    history.appendOutput(text, "agent", "Short result", {
        processedSpans: []
    });

    history.finish({ code: 0, signal: null });

    const [button] = findAll(list, "history-load");

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.ok(loaded);
    assert.equal(loaded.rawOutput, text);
    assert.equal(loaded.rawOutputSpans, null);
    assert.equal(loaded.processedOutput, "Short result");
    assert.equal(loaded.processedOutputSpans.length, 0);
});

test("Agent summaries appear immediately after the originating tool without indentation", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, { results: [result()], droppedResults: 0 });

    const [sectionList] = findAll(list, "history-section-list");
    const rows = findAll(sectionList, "history-section-row");
    const summaries = findAll(sectionList, "history-test-summary");

    assert.equal(rows.length, 3);
    assert.equal(summaries.length, 1);

    const summary = summaries[0];
    const tool = rows[1];

    assert.equal(tool.style.marginInlineStart, "12px");
    assert.equal(summary.style.marginInlineStart, undefined);
    assert.equal(summary.dataset.testOrigin, "agent-tool-1");

    assert.equal(sectionList.children.indexOf(summary), sectionList.children.indexOf(tool) + 1);
    assert.equal(summary.dataset.outcome, "passed");

    const counts = findAll(summary, "history-test-count").map(node => node.textContent);

    assert.deepEqual(counts, ["5 passed", "0 failed", "1 skipped", "6 total"]);

    assert.equal(findAll(summary, "history-test-duration")[0].textContent, "1.25 s");
    assert.match(summary.title, /suites: unknown/);
});

test("Multiple results are rendered separately without duplicating the originating tool", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [
            result(),
            result({ format: "tap", framework: "tap", passed: 2, skipped: 0, total: 2 })
        ],
        droppedResults: 0
    });

    assert.equal(findAll(list, "history-section-row").length, 3);

    const summaries = findAll(list, "history-test-summary");

    assert.equal(summaries.length, 2);
    assert.equal(summaries[0].dataset.testOrigin, "agent-tool-1");
    assert.equal(summaries[1].dataset.testOrigin, "agent-tool-1");

    assert.equal(findAll(summaries[0], "history-test-title")[0].textContent, "Node.js · spec");
    assert.equal(findAll(summaries[1], "history-test-title")[0].textContent, "TAP · tap");
});

test("Test failure styling is independent from tool execution status", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [result({ passed: 4, failed: 1, outcome: "failed" })]
    }, "done");

    const rows = findAll(list, "history-section-row");
    const [summary] = findAll(list, "history-test-summary");

    assert.match(rows[1].className, /status-done/);
    assert.equal(summary.dataset.outcome, "failed");

    const failed = findAll(summary, "history-test-count").find(node => node.dataset.kind === "failed");

    assert.equal(failed.textContent, "1 failed");
});

test("Incomplete results preserve unknown counts and display termination details", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [result({
            outcome: "unknown",
            completion: "incomplete",
            termination: "interrupted",
            passed: 2,
            failed: null,
            skipped: null,
            total: null,
            durationMs: null
        })]
    }, "interrupted");

    const [summary] = findAll(list, "history-test-summary");

    assert.equal(summary.dataset.completion, "incomplete");
    assert.equal(summary.dataset.outcome, "unknown");

    assert.deepEqual(findAll(summary, "history-test-count").map(node => node.textContent), ["2 passed"]);
    assert.equal(findAll(summary, "history-test-incomplete")[0].textContent, "Incomplete");
    assert.equal(findAll(summary, "history-test-duration").length, 0);

    assert.match(summary.title, /failed: unknown/);
    assert.match(summary.title, /Termination: interrupted/);
});

test("Framework-specific result counts remain visible", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [result({
            framework: "pytest",
            format: "console",
            otherCounts: { xfailed: 2, warnings: 3 }
        })]
    });

    const counts = findAll(list, "history-test-count");

    assert.ok(counts.some(node => node.textContent === "2 xfailed"));
    assert.ok(counts.some(node => node.textContent === "3 warnings"));
});

test("Shell results appear at execution level instead of creating artificial tools", () => {
    const { history, list } = fixture();

    history.start({ mode: "shell", input: "node --test" });

    history.finish({
        code: 0,
        signal: null,
        testResults: { results: [result()] }
    });

    const summaries = findAll(list, "history-test-summary");

    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].dataset.testOrigin, "shell-1");
    assert.equal(findAll(list, "history-section-row").length, 0);

    const [details] = findAll(list, "history-details");

    assert.ok(details.children.includes(summaries[0]));
});

function loadFirstHistoryEntry(history, list) {
    let loaded = null;

    history.init(entry => { loaded = entry; });

    assert.equal(typeof list.listeners.click, "function");

    list.listeners.click({
        target: {
            closest(selector) {
                return selector === "[data-history-load]"
                    ? { dataset: { historyLoad: "1" } }
                    : null;
            }
        }
    });

    assert.ok(loaded);

    return loaded;
}

test("History retains the Grid presentation, selection and exact input snapshot", () => {
    const { history, list } = fixture();

    const input = [
        { type: "echo", value: "first" },
        { type: "echo", value: "second" }
    ];

    const inputSource = {
        prefix: "@agent-start",
        raw: "~~:echo first\r\n~~:echo second",
        suffix: "@agent-end"
    };

    history.start({
        mode: "agent", input, inputSource,
        inputView: "grid", selectedModule: 1
    });

    history.finish({ code: 0, signal: null });

    input[1].value = "changed live input";
    inputSource.raw = "changed live source";

    const loaded = loadFirstHistoryEntry(history, list);

    assert.equal(loaded.inputView, "grid");
    assert.equal(loaded.selectedModule, 1);
    assert.equal(loaded.input[1].value, "second");
    assert.equal(loaded.inputSource.raw, "~~:echo first\r\n~~:echo second");
    assert.equal(loaded.inputSource.prefix, "@agent-start");
    assert.equal(loaded.inputSource.suffix, "@agent-end");
});

test("Shell history never restores an Agent presentation or selection", () => {
    const { history, list } = fixture();

    history.start({
        mode: "shell", input: "git status",
        inputView: "grid", selectedModule: 3
    });

    history.finish({ code: 0, signal: null });

    const loaded = loadFirstHistoryEntry(history, list);

    assert.equal(loaded.inputView, "raw");
    assert.equal(loaded.selectedModule, null);
});

function recordExecution(history, {
    mode = "shell", source, cwd = "C:/ProjectA", code = 0,
    signal = null, inputView = "raw", inputSource
}) {
    history.start({
        mode,
        input: mode === "shell" ? source : [],
        effectiveSource: source,
        inputSource: inputSource ?? { prefix: "", raw: source, suffix: "" },
        cwd,
        inputView
    });

    history.finish({ code, signal });
}

test("Duplicate detection compares exact execution source and execution mode", () => {
    const { history } = fixture();
    const source = "Write-Output hello\r\n";

    recordExecution(history, { source });

    const matches = history.findDuplicates({ mode: "shell", source });

    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, 1);
    assert.equal(matches[0].mode, "shell");
    assert.equal(matches[0].cwd, "C:/ProjectA");
    assert.equal(typeof matches[0].startedAt, "number");

    for (const changed of [
        "Write-Output hello\n",
        "Write-Output hello",
        "Write-Output hello \r\n",
        " Write-Output hello\r\n",
        "Write-Output Hello\r\n"
    ]) {
        assert.equal(history.findDuplicates({ mode: "shell", source: changed }).length, 0);
    }

    assert.equal(history.findDuplicates({ mode: "agent", source }).length, 0);
    assert.equal(history.findDuplicates({ mode: "shell", source: "" }).length, 0);
    assert.equal(history.findDuplicates({ mode: "unknown", source }).length, 0);
});

test("Duplicates include every matching retained run regardless of root or outcome", () => {
    const { history } = fixture();
    const source = "Write-Output repeated";

    recordExecution(history, { source, cwd: "C:/ProjectA" });
    recordExecution(history, { source: "Different source" });
    recordExecution(history, { source, cwd: "D:/ProjectB", code: 1 });
    recordExecution(history, { source, cwd: "E:/ProjectC", code: null, signal: "stopped" });

    const matches = history.findDuplicates({ mode: "shell", source });

    assert.equal(matches.length, 3);

    // Matches are returned newest first, independently of display order.
    assert.equal(matches.map(entry => entry.id).join(","), "4,3,1");
    assert.equal(matches.map(entry => entry.cwd).join(","), "E:/ProjectC,D:/ProjectB,C:/ProjectA");

    assert.notEqual(matches[0].status, matches[2].status);
    assert.notEqual(matches[1].status, matches[2].status);

    // The returned metadata must not permit mutation of retained history.
    matches[0].cwd = "Changed";

    assert.equal(history.findDuplicates({ mode: "shell", source })[0].cwd, "E:/ProjectC");
});

test("Agent duplicate detection is independent of Raw, Tools and Grid presentation", () => {
    const { history } = fixture();

    const source = "@agent-start\n~~:echo example\n@agent-end";

    recordExecution(history, {
        mode: "agent", source, inputView: "raw",
        inputSource: { prefix: "", raw: source, suffix: "" }
    });

    recordExecution(history, {
        mode: "agent", source, inputView: "tools",
        inputSource: {
            prefix: "@agent-start",
            raw: "~~:echo example",
            suffix: "@agent-end"
        }
    });

    recordExecution(history, {
        mode: "agent", source, inputView: "grid",
        inputSource: {
            prefix: "@agent-start\n",
            raw: "~~:echo example\n@agent-end",
            suffix: ""
        }
    });

    const matches = history.findDuplicates({ mode: "agent", source });

    assert.equal(matches.length, 3);
    assert.equal(matches.map(entry => entry.id).join(","), "3,2,1");

    assert.equal(history.findDuplicates({
        mode: "agent", source: source.replace("example", "edited example")
    }).length, 0);

    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 0);
});

test("History eviction immediately removes old entries from duplicate detection", () => {
    const { history } = fixture();
    const source = "Write-Output repeated";

    recordExecution(history, { source });

    for (let index = 0; index < 4; index++) {
        recordExecution(history, { source: `Write-Output ${index}` });
    }

    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 1);

    recordExecution(history, { source: "Write-Output evict" });

    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 0);

    recordExecution(history, { source });

    const matches = history.findDuplicates({ mode: "shell", source });

    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, 7);
});

test("Unfinished executions are not returned as completed duplicate attempts", () => {
    const { history } = fixture();
    const source = "Write-Output pending";

    history.start({
        mode: "shell",
        input: source,
        effectiveSource: source,
        cwd: "C:/ProjectA"
    });

    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 0);

    history.finish({ code: null, signal: "stopped" });

    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 1);
});

test("All matching history entries receive temporary highlights without losing execution status", () => {
    const { history, list } = fixture();
    const source = "Write-Output repeated";

    recordExecution(history, { source });
    recordExecution(history, { source: "Different source" });
    recordExecution(history, { source, code: 1 });

    const matches = history.findDuplicates({ mode: "shell", source });

    function rows() {
        return Array.from(list.children).filter(row => row.className === "history-entry");
    }

    const initialStates = rows().map(row => row.children[0].dataset.state).join(",");
    const initialCount = rows().length;

    history.setDuplicateHighlights(matches.map(match => match.id));

    assert.equal(rows().filter(row => row.dataset.duplicateMatch === "true").length, 2);

    assert.equal(rows()
        .filter(row => row.dataset.duplicateMatch === "true")
        .map(row => row.dataset.historyId).join(","), "1,3");

    assert.equal(rows().map(row => row.children[0].dataset.state).join(","), initialStates);
    assert.equal(rows().length, initialCount);

    history.setDuplicateHighlights([]);

    assert.equal(rows().filter(row => row.dataset.duplicateMatch === "true").length, 0);
    assert.equal(rows().map(row => row.children[0].dataset.state).join(","), initialStates);
    assert.equal(history.findDuplicates({ mode: "shell", source }).length, 2);
});

test("History highlighting ignores IDs that are not retained", () => {
    const { history, list } = fixture();

    recordExecution(history, { source: "Write-Output example" });

    history.setDuplicateHighlights([1, 1, 99]);

    const entries = Array.from(list.children).filter(row => row.className === "history-entry");

    assert.equal(entries.length, 1);
    assert.equal(entries[0].dataset.historyId, "1");
    assert.equal(entries[0].dataset.duplicateMatch, "true");

    history.setDuplicateHighlights([99]);

    const highlighted = Array.from(list.children)
        .filter(row => row.dataset.duplicateMatch === "true");

    assert.equal(highlighted.length, 0);
});

test("Ordinary executions do not create test summary rows", () => {
    const { history, list } = fixture();

    history.start({ mode: "shell", input: "git status" });
    history.finish({ code: 0, signal: null });

    assert.equal(findAll(list, "history-test-summary").length, 0);
});

test("Capture errors and omitted results are reported separately from test failures", () => {
    const { history, list } = fixture();

    startAgent(history);
    startTool(history);

    finishTool(history, {
        results: [],
        droppedResults: 3,
        error: "Adapter unavailable"
    });

    assert.equal(findAll(list, "history-test-summary").length, 0);

    const [warning] = findAll(list, "history-test-warning");

    assert.match(warning.textContent, /Adapter unavailable/);
    assert.match(warning.textContent, /3 additional test summaries omitted/);
});