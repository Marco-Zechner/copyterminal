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
        OutputModel: require("../ui/output-model")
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