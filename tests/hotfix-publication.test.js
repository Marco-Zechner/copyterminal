const test = require("node:test");
const assert = require("node:assert/strict");

const { planPublication, createCoordinator } = require("../ui/hotfix-publication");
const { projectSources } = require("../ui/highlight-projection");
const { createState } = require("../ui/editor-state");

function parts(raw, prefix = "", suffix = "") {
    return { prefix, raw, suffix };
}

function assertPlan(original, proposed, expectedRaw) {
    const result = planPublication(original, proposed);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.parts.prefix, original.prefix);
    assert.equal(result.parts.suffix, original.suffix);
    assert.equal(result.parts.raw, expectedRaw);
    assert.equal(projectSources(result.parts).source, proposed);

    return result;
}

test("Raw-only documents preserve the exact proposed canonical source", () => {
    assertPlan(parts("old"), "new\r\nkeep\nother\r", "new\r\nkeep\nother\r");
});

test("Existing virtual separators remain outside the raw editor", () => {
    const original = parts("old", "prefix", "suffix");

    assertPlan(original, "prefix\nnew\nsuffix", "new");
});

test("Existing explicit raw line endings remain inside the raw editor", () => {
    const original = parts("\r\nold\r\n", "prefix", "suffix");

    assertPlan(original, "prefix\r\nnew\r\nsuffix", "\r\nnew\r\n");
});

test("Mixed endings in unchanged fragments are preserved", () => {
    const original = parts("old", "A\r\nB\n", "\rC\nD");

    assertPlan(original, "A\r\nB\nnew\rC\nD", "new");
});

test("A correction can introduce an explicit newline instead of a virtual separator", () => {
    const original = parts("old", "prefix", "suffix");

    assertPlan(original, "prefix\r\nnew\nsuffix", "\r\nnew");
});

test("An empty raw region can receive new content", () => {
    const original = parts("", "prefix\n", "\nsuffix");

    assertPlan(original, "prefix\nnew\nsuffix", "new");
});

test("Removing all raw text retains both original fragments", () => {
    const original = parts("old", "prefix", "suffix");

    assertPlan(original, "prefix\nsuffix", "");
});

test("Complete deletion is supported when the document has no fragments", () => {
    assertPlan(parts("original"), "", "");
});

test("Unchanged source retains the original fragment representation", () => {
    const original = parts("\nold\n", "prefix", "suffix");
    const source = projectSources(original).source;

    const result = planPublication(original, source);

    assert.equal(result.ok, true);
    assert.equal(result.changed, false);
    assert.deepEqual(result.parts, original);
});

test("Prefix modifications cannot be published into Raw", () => {
    const original = parts("old", "prefix", "suffix");

    const result = planPublication(original, "changed-prefix\nnew\nsuffix");

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.match(result.error, /prefix or suffix/);
});

test("Suffix modifications cannot be published into Raw", () => {
    const original = parts("old", "prefix", "suffix");

    const result = planPublication(original, "prefix\nnew\nchanged-suffix");

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
});

test("Overlapping prefix and suffix matches cannot authorize publication", () => {
    const original = parts("old", "same", "same");
    const result = planPublication(original, "same");

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
});

test("Missing required region separation rejects publication", () => {
    const original = parts("old", "prefix", "suffix");

    const result = planPublication(original, "prefixnewsuffix");

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.match(result.error, /represented exactly/);
});

test("Insertion into an empty raw region preserves the existing separator arrangement", () => {
    const original = parts("", "prefix", "suffix");

    assertPlan(original, "prefix\nnew\nsuffix", "\nnew");
});

test("Split CRLF between editors remains exactly representable", () => {
    const original = parts("\nold\r", "prefix\r", "\nsuffix");

    assertPlan(original, "prefix\r\nnew\r\nsuffix", "\nnew\r");
});

test("Publication planning never mutates the original parts", () => {
    const original = Object.freeze(parts("old", "prefix", "suffix"));

    assertPlan(original, "prefix\nnew\nsuffix", "new");
    assert.equal(original.raw, "old");
});

function fixture(raw = "old", prefix = "", suffix = "") {
    const editor = createState(raw);
    let fragments = { prefix, suffix };
    let arrangementRevision = 0;
    let publications = 0;

    const coordinator = createCoordinator({
        getParts() {
            return { ...fragments, raw: editor.getValue() };
        },

        captureRevision() {
            return {
                raw: editor.capture(),
                arrangement: arrangementRevision
            };
        },

        matchesRevision(revision) {
            return revision.arrangement === arrangementRevision &&
                editor.matchesCapture(revision.raw);
        },

        applyRaw(source, revision) {
            publications++;
            return editor.applyExact(source, revision.raw);
        }
    });

    return {
        editor,
        coordinator,
        getPublications: () => publications,
        getFragments: () => ({ ...fragments }),
        changeFragments(next) {
            fragments = { ...next };
            arrangementRevision++;
        }
    };
}

test("Coordinator captures the complete effective source", () => {
    const { coordinator } = fixture("old", "prefix", "suffix");

    const captured = coordinator.capture();

    assert.equal(captured.source, "prefix\nold\nsuffix");
    assert.equal(Object.isFrozen(captured), true);
    assert.equal(Object.isFrozen(captured.parts), true);
    assert.equal(coordinator.matchesCapture(captured), true);
});

test("Coordinator publishes a successful correction as one undo operation", () => {
    const fixtureState = fixture("old\r\nkeep", "prefix", "suffix");
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();

    const result = coordinator.publish(captured, "prefix\nnew\r\nkeep\nsuffix");

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(editor.getValue(), "new\r\nkeep");
    assert.equal(fixtureState.getPublications(), 1);
    assert.deepEqual(fixtureState.getFragments(), {
        prefix: "prefix", suffix: "suffix"
    });

    assert.equal(editor.undo().source, "old\r\nkeep");
    assert.equal(editor.redo().source, "new\r\nkeep");
});

test("Concurrent raw edits prevent publication", () => {
    const fixtureState = fixture();
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();

    editor.accept("user edit");

    const result = coordinator.publish(captured, "corrected");

    assert.equal(result.ok, false);
    assert.equal(editor.getValue(), "user edit");
    assert.equal(fixtureState.getPublications(), 0);
});

test("Edit-and-undo conflicts prevent publication despite identical text", () => {
    const fixtureState = fixture();
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();

    editor.accept("temporary edit");
    editor.undo();

    assert.equal(editor.getValue(), captured.source);

    const result = coordinator.publish(captured, "corrected");

    assert.equal(result.ok, false);
    assert.equal(fixtureState.getPublications(), 0);
});

test("Fragment modifications prevent publication", () => {
    const fixtureState = fixture("old", "prefix", "suffix");
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();

    fixtureState.changeFragments({ prefix: "new prefix", suffix: "suffix" });

    const result = coordinator.publish(captured, "prefix\nnew\nsuffix");

    assert.equal(result.ok, false);
    assert.equal(editor.getValue(), "old");
    assert.equal(fixtureState.getPublications(), 0);
});

test("Restoring modified fragments does not restore capture validity", () => {
    const fixtureState = fixture("old", "prefix", "suffix");
    const { coordinator } = fixtureState;

    const captured = coordinator.capture();

    fixtureState.changeFragments({ prefix: "changed", suffix: "suffix" });
    fixtureState.changeFragments({ prefix: "prefix", suffix: "suffix" });

    assert.equal(coordinator.matchesCapture(captured), false);

    const result = coordinator.publish(captured, "prefix\nnew\nsuffix");

    assert.equal(result.ok, false);
    assert.equal(fixtureState.getPublications(), 0);
});

test("Captures cannot be reused across publication coordinators", () => {
    const first = fixture();
    const second = fixture();

    const captured = first.coordinator.capture();

    assert.equal(second.coordinator.matchesCapture(captured), false);
    assert.equal(second.coordinator.publish(captured, "new").ok, false);
    assert.equal(second.getPublications(), 0);
});

test("Rejected fragment corrections never call the editor publication callback", () => {
    const fixtureState = fixture("old", "prefix", "suffix");
    const { coordinator } = fixtureState;

    const captured = coordinator.capture();
    const result = coordinator.publish(captured, "changed\nnew\nsuffix");

    assert.equal(result.ok, false);
    assert.equal(fixtureState.getPublications(), 0);
});

test("Unchanged corrections never create additional editor history", () => {
    const fixtureState = fixture();
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();
    const size = editor.getHistorySize();
    const result = coordinator.publish(captured, captured.source);

    assert.equal(result.ok, true);
    assert.equal(result.changed, false);
    assert.equal(editor.getHistorySize(), size);
    assert.equal(fixtureState.getPublications(), 0);
});

test("Editor retention rejection propagates without modifying source", () => {
    const fixtureState = fixture();
    const { coordinator, editor } = fixtureState;

    const captured = coordinator.capture();
    const proposed = "x".repeat(2000000);

    const result = coordinator.publish(captured, proposed);

    assert.equal(result.ok, false);
    assert.match(result.error, /undo retention budget/);
    assert.equal(editor.getValue(), "old");
    assert.equal(editor.matchesCapture(captured.revision.raw), true);
});

test("A successful changed publication invalidates its original capture", () => {
    const { coordinator, editor } = fixture();
    const captured = coordinator.capture();

    assert.equal(coordinator.publish(captured, "new").ok, true);
    assert.equal(coordinator.publish(captured, "another").ok, false);
    assert.equal(editor.getValue(), "new");
});