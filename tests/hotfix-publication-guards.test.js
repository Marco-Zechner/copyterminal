const test = require("node:test");
const assert = require("node:assert/strict");

const { createState, HISTORY_LIMITS } = require("../ui/editor-state");

test("Captures cannot be reused across independent document instances", () => {
    const first = createState("identical");
    const second = createState("identical");

    const captured = first.capture();

    assert.equal(first.matchesCapture(captured), true);
    assert.equal(second.matchesCapture(captured), false);

    const result = second.applyExact("replacement", captured);

    assert.equal(result.ok, false);
    assert.equal(second.getValue(), "identical");
});

test("Copied capture properties cannot impersonate an editor capture", () => {
    const editor = createState("original");
    const captured = editor.capture();

    assert.equal(editor.matchesCapture({ ...captured }), false);
    assert.equal(editor.applyExact("replacement", { ...captured }).ok, false);
    assert.equal(editor.getValue(), "original");
});

test("Multiple captures of an unchanged revision remain valid", () => {
    const editor = createState("original");
    const first = editor.capture();
    const second = editor.capture();

    assert.equal(editor.matchesCapture(first), true);
    assert.equal(editor.matchesCapture(second), true);

    assert.equal(editor.applyExact("changed", second).ok, true);

    assert.equal(editor.matchesCapture(first), false);
    assert.equal(editor.matchesCapture(second), false);
});

test("Oversized corrections cannot remove their own undo snapshot", () => {
    const original = "a".repeat(Math.floor(HISTORY_LIMITS.maxChars / 4) + 1);
    const proposed = "b".repeat(original.length);

    const editor = createState(original);
    const captured = editor.capture();
    const size = editor.getHistorySize();

    const result = editor.applyExact(proposed, captured);

    assert.equal(result.ok, false);
    assert.match(result.error, /undo retention budget/);
    assert.equal(editor.getValue(), original);
    assert.equal(editor.getRevision(), captured.revision);
    assert.equal(editor.getHistorySize(), size);
});

test("A correction fitting exactly within the undo budget remains undoable", () => {
    const original = "a".repeat(Math.floor(HISTORY_LIMITS.maxChars / 4));
    const proposed = "b".repeat(original.length);

    const editor = createState(original);
    const result = editor.applyExact(proposed, editor.capture());

    assert.equal(result.ok, true, result.error);
    assert.equal(editor.canUndo(), true);
    assert.equal(editor.undo().source, original);
    assert.equal(editor.redo().source, proposed);
});

test("Oversized unchanged documents remain valid no-op publications", () => {
    const source = "x".repeat(HISTORY_LIMITS.maxChars);

    const editor = createState(source);
    const captured = editor.capture();

    const result = editor.applyExact(source, captured);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(editor.getRevision(), captured.revision);
});

test("Failed oversized publication preserves the existing redo branch", () => {
    const editor = createState("original");

    editor.applyExact("changed", editor.capture());
    editor.undo();

    const captured = editor.capture();
    const result = editor.applyExact("x".repeat(HISTORY_LIMITS.maxChars), captured);

    assert.equal(result.ok, false);
    assert.equal(editor.canRedo(), true);
    assert.equal(editor.redo().source, "changed");
});