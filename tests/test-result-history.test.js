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
        AgentProtocol: { INVOCATION_PREFIX: "~~:" }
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