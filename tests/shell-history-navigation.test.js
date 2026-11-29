const test = require("node:test");
const assert = require("node:assert/strict");

const {
    resolveNavigationInput, resolveOutputTarget, resolveShellOutputTarget,
    projectInputRange
} = require("../ui/history-navigation");

function range(start, end) {
    return { start, end };
}

function fixture() {
    const section = {
        id: "shell-section-1",
        status: "done",
        rawOutputRanges: [range(20, 40)],
        processedOutputRanges: [range(20, 40)],
        children: []
    };

    const run = {
        id: "shell-run-1", kind: "shell-run", status: "done",
        rawOutputRanges: [range(10, 50)],
        processedOutputRanges: [range(10, 50)]
    };

    const entry = {
        mode: "shell", status: "done", sections: [section],
        shellNavigation: run
    };

    return { entry, section, run };
}

test("Shell navigation conservatively selects the whole original script", () => {
    const { entry, section } = fixture();

    assert.deepEqual(resolveNavigationInput(entry, section, 50), {
        moduleIndex: null, range: range(0, 50), fallback: true
    });

    assert.equal(resolveNavigationInput(entry, section, 0), null);
});

test("Whole-script navigation preserves independent input fragment coordinates", () => {
    const { entry, section } = fixture();

    const parts = {
        prefix: "First\r\n",
        raw: "Second",
        suffix: "Third"
    };

    const source = "First\r\nSecond\nThird";
    const target = resolveNavigationInput(entry, section, source.length);

    assert.deepEqual(projectInputRange(parts, source, target.range), [
        { key: "prefix", start: 0, end: 6 },
        { key: "raw", start: 0, end: 6 },
        { key: "suffix", start: 0, end: 5 }
    ]);
});

test("Detected Shell sections resolve their recorded output ranges", () => {
    const { entry, section } = fixture();

    for (const view of ["raw", "processed"]) {
        assert.deepEqual(resolveShellOutputTarget(entry, section.id, view, 60), {
            kind: "exact",
            ranges: [range(20, 40)],
            message: "Detected Shell section"
        });
    }
});

test("Execution-level Shell navigation does not require an artificial section", () => {
    const { entry, run } = fixture();

    entry.sections = [];

    assert.deepEqual(resolveShellOutputTarget(entry, run.id, "raw", 60), {
        kind: "whole-shell",
        ranges: [range(10, 50)],
        message: "Whole Shell execution output"
    });
});

test("Unmapped Shell sections fall back to real whole-run output", () => {
    const { entry, section } = fixture();

    section.rawOutputRanges = [];

    const result = resolveShellOutputTarget(entry, section.id, "raw", 60);

    assert.equal(result.kind, "whole-shell");
    assert.deepEqual(result.ranges, [range(10, 50)]);
    assert.match(result.message, /No mapped section/);
});

test("Unmapped live Shell sections remain pending", () => {
    const { entry, section } = fixture();

    entry.status = "running";
    section.rawOutputRanges = [];

    assert.deepEqual(resolveShellOutputTarget(entry, section.id, "raw", 60), {
        kind: "pending",
        ranges: [],
        message: "Selected Shell output is not available yet"
    });
});

test("Shell navigation explicitly reports unavailable output", () => {
    const { entry, section, run } = fixture();

    section.processedOutputRanges = [];
    run.processedOutputRanges = [];

    assert.equal(resolveShellOutputTarget(entry, section.id, "processed", 60).kind,
        "unavailable");

    assert.equal(resolveShellOutputTarget(entry, "missing", "processed", 60), null);
});

function nestedFixture() {
    const nested = { id: "nested-1", status: "done", children: [] };

    const tool = {
        id: "agent-tool-1", kind: "tool", status: "done",
        moduleIndex: 3, inputRange: range(10, 40),
        rawOutputRanges: [range(20, 50)],
        processedOutputRanges: [range(15, 30)],
        children: [nested]
    };

    const section = {
        id: "agent-section-1", status: "done",
        rawOutputRanges: [range(20, 50)],
        processedOutputRanges: [range(15, 30)],
        children: [tool]
    };

    return {
        entry: { mode: "agent", sections: [section] },
        section, tool, nested
    };
}

test("Nested PowerShell input resolves to its containing Agent tool", () => {
    const { entry, nested } = nestedFixture();

    assert.deepEqual(resolveNavigationInput(entry, nested, 50), {
        moduleIndex: 3, range: range(10, 40), fallback: true
    });
});

test("Nested PowerShell output uses the containing tool's independent ranges", () => {
    const { entry, nested } = nestedFixture();

    assert.deepEqual(resolveOutputTarget(entry.sections, nested.id, "raw", 60), {
        kind: "parent-tool",
        ranges: [range(20, 50)],
        message: "Containing Agent tool output"
    });

    assert.deepEqual(resolveOutputTarget(entry.sections, nested.id, "processed", 60), {
        kind: "parent-tool",
        ranges: [range(15, 30)],
        message: "Containing Agent tool output"
    });
});

test("Nested PowerShell output preserves the parent tool's omission fallback", () => {
    const { entry, section, tool, nested } = nestedFixture();

    tool.processedOutputRanges = [];
    section.processedSectionOutputRanges = [range(30, 35)];
    section.outputStats = { omittedChars: 50 };

    const result = resolveOutputTarget(entry.sections, nested.id, "processed", 60);

    assert.equal(result.kind, "section-summary");
    assert.deepEqual(result.ranges, [range(30, 35)]);
    assert.match(result.message, /Containing Agent tool/);
    assert.match(result.message, /omitted/);
});