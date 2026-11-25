const test = require("node:test");
const assert = require("node:assert/strict");

const {
    HISTORY_LIMITS, preferredRange, createState
} = require("../ui/editor-state");

test("editor state keeps original source separate from normalized text", () => {
    const source = "first\r\nsecond\rthird\n";
    const state = createState(source);

    assert.equal(state.getValue(), source);
    assert.equal(state.getView(), "first\nsecond\nthird\n");
    assert.equal(state.accept(state.getView()), source);
    assert.equal(state.getHistorySize(), 1);
});

test("programmatic source replacement preserves exact line endings", () => {
    const state = createState("old\n");

    const source = "new\r\nmixed\rvalue\n";

    assert.equal(state.setValue(source), "new\nmixed\nvalue\n");
    assert.equal(state.getValue(), source);
    assert.equal(state.getHistorySize(), 1);

    state.setValue("new\nmixed\nvalue\n");

    assert.equal(state.getValue(), "new\nmixed\nvalue\n");
    assert.equal(state.getHistorySize(), 1);
});

test("selection-based replacement preserves unaffected source regions", () => {
    const state = createState("first\r\nold\rthird\n");

    const result = state.accept("first\nupdated\nthird\n", {
        inputType: "insertText",
        start: 6,
        end: 9
    });

    assert.equal(result, "first\r\nupdated\rthird\n");
    assert.equal(state.getHistorySize(), 2);
});

test("native deletion ranges disambiguate repeated line endings", () => {
    const backward = createState("x\r\nx\rx\n");

    assert.equal(backward.accept("x\nx\n", {
        inputType: "deleteContentBackward",
        start: 2,
        end: 2
    }), "x\rx\n");

    const forward = createState("x\r\nx\rx\n");

    assert.equal(forward.accept("x\nx\n", {
        inputType: "deleteContentForward",
        start: 4,
        end: 4
    }), "x\r\nx\r");

    assert.deepEqual(preferredRange("a😀b", "ab", {
        inputType: "deleteContentBackward",
        start: 3,
        end: 3
    }), { start: 1, end: 3 });
});

test("clipboard insertion retains supplied mixed line endings", () => {
    const state = createState("first\r\nlast\r\n");
    const pasted = "alpha\rbeta\ngamma\r\n";

    const result = state.accept("first\nalpha\nbeta\ngamma\nlast\n", {
        inputType: "insertFromPaste",
        start: 6,
        end: 6,
        insertedText: pasted
    });

    assert.equal(result, "first\r\n" + pasted + "last\r\n");
});

test("native grouped undo and redo restore exact retained source snapshots", () => {
    const initial = "first\r\nlast\r";
    const state = createState(initial);

    const pasted = state.accept("first\none\ntwo\nlast\n", {
        inputType: "insertFromPaste",
        start: 6,
        end: 6,
        insertedText: "one\ntwo\r\n"
    });

    assert.equal(pasted, "first\r\none\ntwo\r\nlast\r");

    const edited = state.accept("first\nONE\ntwo\nlast\n", {
        inputType: "insertText",
        start: 6,
        end: 9
    });

    assert.equal(edited, "first\r\nONE\ntwo\r\nlast\r");

    assert.equal(state.accept("first\nlast\n", {
        inputType: "historyUndo"
    }), initial);

    assert.equal(state.accept("first\nONE\ntwo\nlast\n", {
        inputType: "historyRedo"
    }), edited);

    assert.equal(state.accept("first\none\ntwo\nlast\n", {
        inputType: "historyUndo"
    }), pasted);
});

test("editing after undo discards stale redo snapshots", () => {
    const state = createState("first\r\n");

    state.accept("second\n", {
        inputType: "insertText"
    });

    state.accept("first\n", {
        inputType: "historyUndo"
    });

    state.accept("third\n", {
        inputType: "insertText"
    });

    assert.equal(state.getValue(), "third\r\n");
    assert.equal(state.getHistorySize(), 2);

    state.accept("second\n", {
        inputType: "historyRedo"
    });

    assert.equal(state.getValue(), "second\r\n");
    assert.equal(state.getHistorySize(), 1);
});

test("source history remains bounded by entry count and text size", () => {
    const state = createState("initial\r\n");

    for (let i = 0; i < HISTORY_LIMITS.maxEntries + 20; i++) {
        state.accept(`line ${i}\n`);
    }

    assert.equal(state.getHistorySize(), HISTORY_LIMITS.maxEntries);

    const large = "x".repeat(800000);
    const largeState = createState(large + "\r\n");

    largeState.accept("y" + large + "\n");

    assert.equal(largeState.getHistorySize(), 1);
    assert.equal(largeState.getValue(), "y" + large + "\r\n");
});

test("unmatched native history events reconcile rather than losing visible text", () => {
    const state = createState("one\r\ntwo\rthree\n");

    state.accept("one\nnew\nthree\n", {
        inputType: "historyUndo"
    });

    assert.equal(state.getValue(), "one\r\nnew\rthree\n");
    assert.equal(state.getView(), "one\nnew\nthree\n");
    assert.equal(state.getHistorySize(), 1);
});

test("incomplete native edit metadata remains safe", () => {
    const state = createState("old\r\nlast\r");

    assert.equal(state.accept("new\nlast\n", {
        start: 100,
        end: 200
    }), "new\r\nlast\r");

    assert.equal(state.accept("new\nlast\n"), "new\r\nlast\r");

    assert.equal(state.accept(""), "");
    assert.equal(state.getView(), "");
});