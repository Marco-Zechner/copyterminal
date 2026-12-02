const test = require("node:test");
const assert = require("node:assert/strict");

const { createState } = require("../ui/editor-state");

test("Editor capture contains the exact source and its revision", () => {
    const source = "A\r\nB\nC\rD";
    const editor = createState(source);
    const captured = editor.capture();

    assert.equal(captured.source, source);
    assert.equal(captured.revision, editor.getRevision());
    assert.equal(Object.isFrozen(captured), true);
    assert.equal(editor.matchesCapture(captured), true);
});

test("Native edits advance the canonical document revision", () => {
    const editor = createState("original");
    const captured = editor.capture();

    editor.accept("modified");

    assert.ok(editor.getRevision() > captured.revision);
    assert.equal(editor.matchesCapture(captured), false);
});

test("Programmatic source replacement advances the revision", () => {
    const editor = createState("original");
    const captured = editor.capture();

    editor.setValue("replacement");

    assert.equal(editor.getValue(), "replacement");
    assert.ok(editor.getRevision() > captured.revision);
    assert.equal(editor.matchesCapture(captured), false);
});

test("No-op source assignments preserve the current revision", () => {
    const editor = createState("A\r\nB");
    const captured = editor.capture();

    editor.setValue("A\r\nB");
    editor.accept("A\nB");

    assert.equal(editor.getRevision(), captured.revision);
    assert.equal(editor.matchesCapture(captured), true);
});

test("Line-ending-only changes advance the canonical revision", () => {
    const editor = createState("A\r\nB");
    const captured = editor.capture();

    editor.setValue("A\nB");

    assert.equal(editor.getView(), "A\nB");
    assert.ok(editor.getRevision() > captured.revision);
    assert.equal(editor.matchesCapture(captured), false);
});

test("Exact publication preserves all canonical source characters", () => {
    const editor = createState("A\r\nold\nC\rD");

    const result = editor.applyExact("A\r\nnew\nC\rD", editor.capture());

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(result.source, "A\r\nnew\nC\rD");
    assert.equal(result.view, "A\nnew\nC\nD");
    assert.equal(editor.getValue(), result.source);
    assert.equal(editor.getRevision(), result.revision);
});

test("Exact publication preserves leading BOM and trailing whitespace", () => {
    const editor = createState("\uFEFFold\r\n");

    const result = editor.applyExact("\uFEFFnew \t\r\n", editor.capture());

    assert.equal(result.ok, true, result.error);
    assert.equal(editor.getValue(), "\uFEFFnew \t\r\n");
});

test("Exact publication supports an explicitly empty document", () => {
    const editor = createState("original");

    const result = editor.applyExact("", editor.capture());

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(editor.getValue(), "");
    assert.equal(editor.getView(), "");
});

test("A stale capture cannot overwrite newer source", () => {
    const editor = createState("original");
    const captured = editor.capture();

    editor.accept("user edit");

    const revision = editor.getRevision();
    const result = editor.applyExact("Hotfix proposal", captured);

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.match(result.error, /changed since the captured revision/);
    assert.equal(editor.getValue(), "user edit");
    assert.equal(editor.getRevision(), revision);
});

test("Edit and native undo cannot make an old capture valid again", () => {
    const editor = createState("A\r\nB");
    const captured = editor.capture();

    editor.accept("A\nmodified");
    editor.accept("A\nB", { inputType: "historyUndo" });

    assert.equal(editor.getValue(), captured.source);
    assert.ok(editor.getRevision() > captured.revision);
    assert.equal(editor.matchesCapture(captured), false);

    const result = editor.applyExact("stale proposal", captured);

    assert.equal(result.ok, false);
    assert.equal(editor.getValue(), "A\r\nB");
});

test("Edit and explicit undo cannot make an old capture valid again", () => {
    const editor = createState("original");
    const captured = editor.capture();

    editor.applyExact("modified", captured);
    editor.undo();

    assert.equal(editor.getValue(), captured.source);
    assert.equal(editor.matchesCapture(captured), false);
    assert.equal(editor.applyExact("stale proposal", captured).ok, false);
});

test("A successful correction is one explicit undo operation", () => {
    const original = "A\r\nold\nB\rC";
    const corrected = "X\r\nnew\nY\rC";
    const editor = createState(original);

    const before = editor.getHistorySize();
    const publication = editor.applyExact(corrected, editor.capture());

    assert.equal(publication.ok, true);
    assert.equal(editor.getHistorySize(), before + 1);

    const undo = editor.undo();

    assert.equal(undo.changed, true);
    assert.equal(undo.source, original);
    assert.equal(editor.getValue(), original);

    const redo = editor.redo();

    assert.equal(redo.changed, true);
    assert.equal(redo.source, corrected);
    assert.equal(editor.getValue(), corrected);
    assert.ok(redo.revision > undo.revision);
});

test("Exact undo supports changes invisible in the normalized textarea", () => {
    const editor = createState("A\r\nB");
    const result = editor.applyExact("A\nB", editor.capture());

    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    assert.equal(result.view, "A\nB");

    assert.equal(editor.undo().source, "A\r\nB");
    assert.equal(editor.redo().source, "A\nB");
});

test("Unchanged publication does not create an undo entry", () => {
    const editor = createState("original");
    const captured = editor.capture();
    const size = editor.getHistorySize();

    const result = editor.applyExact("original", captured);

    assert.equal(result.ok, true);
    assert.equal(result.changed, false);
    assert.equal(editor.getHistorySize(), size);
    assert.equal(editor.getRevision(), captured.revision);
});

test("A new edit after undo invalidates the redo branch", () => {
    const editor = createState("original");

    editor.applyExact("first", editor.capture());
    editor.undo();

    assert.equal(editor.canRedo(), true);

    editor.applyExact("second", editor.capture());

    assert.equal(editor.canRedo(), false);
    assert.equal(editor.redo().changed, false);
    assert.equal(editor.getValue(), "second");
});

test("Native edits after exact publication remain in canonical history", () => {
    const editor = createState("A\r\nold");

    editor.applyExact("A\r\nnew", editor.capture());
    editor.accept("A\nnew!");

    assert.equal(editor.undo().source, "A\r\nnew");
    assert.equal(editor.undo().source, "A\r\nold");
    assert.equal(editor.redo().source, "A\r\nnew");
    assert.equal(editor.redo().source, "A\r\nnew!");
});

test("Undo and redo at history boundaries preserve the revision", () => {
    const editor = createState("original");
    const revision = editor.getRevision();

    assert.equal(editor.canUndo(), false);
    assert.equal(editor.canRedo(), false);
    assert.equal(editor.undo().changed, false);
    assert.equal(editor.redo().changed, false);
    assert.equal(editor.getRevision(), revision);
});

test("Invalid publication source and missing capture cannot modify the editor", () => {
    const editor = createState("original");

    assert.throws(() => editor.applyExact(null, editor.capture()), TypeError);
    assert.equal(editor.applyExact("replacement", null).ok, false);
    assert.equal(editor.applyExact("replacement", {}).ok, false);
    assert.equal(editor.getValue(), "original");
});

test("Independent editor states do not share revisions or undo history", () => {
    const first = createState("original");
    const second = createState("original");
    const captured = second.capture();

    first.applyExact("changed", first.capture());

    assert.equal(second.matchesCapture(captured), true);
    assert.equal(second.canUndo(), false);
    assert.equal(second.getValue(), "original");
});

test("Revision tracking survives bounded history eviction", () => {
    const editor = createState("original");
    const original = editor.capture();

    for (let i = 0; i < 150; i++) {
        const captured = editor.capture();
        const result = editor.applyExact(`revision ${i}`, captured);

        assert.equal(result.ok, true);
        assert.ok(result.revision > captured.revision);
    }

    assert.ok(editor.getHistorySize() <= 100);
    assert.equal(editor.matchesCapture(original), false);
});