const test = require("node:test");
const assert = require("node:assert/strict");

const {
    validateSnapshot, validRange, resolveInputTarget, projectInputRange
} = require("../ui/history-navigation");

const { projectSources } = require("../ui/highlight-projection");

function fixture(overrides = {}) {
    const entry = {
        id: 5, mode: "agent",
        effectiveSource: "Original source\r\n",
        rawOutput: "Raw result\r\n",
        processedOutput: "Processed result\n"
    };

    const workspace = {
        busy: false,
        historyId: entry.id,
        mode: entry.mode,
        source: entry.effectiveSource,
        rawOutput: entry.rawOutput,
        processedOutput: entry.processedOutput,
        ...overrides
    };

    return { entry, workspace };
}

test("Navigation accepts the exact displayed execution snapshot", () => {
    const { entry, workspace } = fixture();

    assert.equal(validateSnapshot(entry, workspace), null);
});

test("Navigation never confuses different executions with identical input and output", () => {
    const { entry, workspace } = fixture({ historyId: 6 });

    assert.match(validateSnapshot(entry, workspace), /Use Load/);
});

test("Navigation requires the corresponding execution mode", () => {
    const { entry, workspace } = fixture({ mode: "shell" });

    assert.match(validateSnapshot(entry, workspace), /Use Load/);
});

test("Whitespace, physical line ending and rendered source changes reject navigation", () => {
    for (const source of [
        "Original source\n",
        "Original source \r\n",
        "Changed source\r\n",
        null
    ]) {
        const { entry, workspace } = fixture({ source });

        assert.match(validateSnapshot(entry, workspace), /Current input differs/);
    }
});

test("Navigation rejects replaced output independently in both output views", () => {
    for (const overrides of [
        { rawOutput: "New result" },
        { processedOutput: "" }
    ]) {
        const { entry, workspace } = fixture(overrides);

        assert.match(validateSnapshot(entry, workspace), /Current output differs/);
    }
});

test("Navigation waits for asynchronous source preparation", () => {
    const { entry, workspace } = fixture({ busy: true });

    assert.match(validateSnapshot(entry, workspace), /preparation/);
});

test("Valid ranges are nonempty bounded UTF-16 intervals", () => {
    assert.ok(validRange({ start: 0, end: 3 }, 3));

    for (const range of [
        null,
        {},
        { start: -1, end: 2 },
        { start: 2, end: 2 },
        { start: 3, end: 2 },
        { start: 0, end: 4 },
        { start: 0.5, end: 2 },
        { start: 0, end: Infinity }
    ]) {
        assert.ok(!validRange(range, 3));
    }
});

test("Explicit tool and directive targets retain their module indices", () => {
    const node = {
        id: "agent-tool-2",
        moduleIndex: 4,
        inputRange: { start: 10, end: 20 },
        status: "skipped"
    };

    assert.deepEqual(resolveInputTarget(node, 50), {
        moduleIndex: 4,
        range: { start: 10, end: 20 },
        fallback: false
    });
});

test("Implicit sections resolve to their first mapped child", () => {
    const node = {
        id: "agent-section-0",
        moduleIndex: null,
        inputRange: null,
        children: [
            { id: "agent-tool-1", inputRange: null },
            {
                id: "agent-tool-2",
                moduleIndex: 3,
                inputRange: { start: 15, end: 25 }
            }
        ]
    };

    assert.deepEqual(resolveInputTarget(node, 50), {
        moduleIndex: 3,
        range: { start: 15, end: 25 },
        fallback: true
    });
});

test("Missing source ranges never become fabricated selections", () => {
    assert.equal(resolveInputTarget({
        id: "agent-tool-1", inputRange: null
    }, 50), null);

    assert.equal(resolveInputTarget({
        id: "agent-section-0", children: []
    }, 50), null);
});

test("Repeated identical commands project to distinct local offsets", () => {
    const command = "~~:echo Same";

    const parts = {
        prefix: "Before 😀\r\n",
        raw: command + "\r\n" + command,
        suffix: "After"
    };

    const document = projectSources(parts);

    const first = document.source.indexOf(command);
    const second = document.source.lastIndexOf(command);

    assert.deepEqual(projectInputRange(parts, document.source, {
        start: first, end: first + command.length
    }), [
        { key: "raw", start: 0, end: command.length }
    ]);

    assert.deepEqual(projectInputRange(parts, document.source, {
        start: second, end: second + command.length
    }), [
        { key: "raw", start: command.length + 1, end: command.length * 2 + 1 }
    ]);
});

test("Ranges in prefix and suffix use independent textarea coordinates", () => {
    const parts = {
        prefix: "Before\r\nFirst",
        raw: "Main body",
        suffix: "After\r\nLast"
    };

    const document = projectSources(parts);

    const first = document.source.indexOf("First");
    const last = document.source.indexOf("Last");

    assert.deepEqual(projectInputRange(parts, document.source, {
        start: first, end: first + 5
    }), [{ key: "prefix", start: 7, end: 12 }]);

    assert.deepEqual(projectInputRange(parts, document.source, {
        start: last, end: last + 4
    }), [{ key: "suffix", start: 6, end: 10 }]);
});

test("A range spanning multiple source regions excludes virtual separators", () => {
    const parts = {
        prefix: "abc",
        raw: "def",
        suffix: "ghi"
    };

    const document = projectSources(parts);

    assert.equal(document.source, "abc\ndef\nghi");

    assert.deepEqual(projectInputRange(parts, document.source, {
        start: 1, end: 10
    }), [
        { key: "prefix", start: 1, end: 3 },
        { key: "raw", start: 0, end: 3 },
        { key: "suffix", start: 0, end: 2 }
    ]);
});

test("Virtual separators alone do not produce a misleading selection", () => {
    const parts = { prefix: "abc", raw: "def", suffix: "" };

    assert.deepEqual(projectInputRange(parts, "abc\ndef", {
        start: 3, end: 4
    }), []);
});

test("Redistributed source fragments preserve mappings without restoring the old arrangement", () => {
    const source = "First\nSecond\nThird";
    const range = { start: 6, end: 12 };

    assert.deepEqual(projectInputRange({
        prefix: "", raw: source, suffix: ""
    }, source, range), [
        { key: "raw", start: 6, end: 12 }
    ]);

    assert.deepEqual(projectInputRange({
        prefix: "First", raw: "", suffix: "Second\nThird"
    }, source, range), [
        { key: "suffix", start: 0, end: 6 }
    ]);
});

test("Changed source and invalid coordinates cannot be projected", () => {
    const parts = { prefix: "", raw: "abc", suffix: "" };

    assert.equal(projectInputRange(parts, "changed", {
        start: 0, end: 3
    }), null);

    assert.equal(projectInputRange(parts, "abc", {
        start: 0, end: 4
    }), null);
});