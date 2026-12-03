const test = require("node:test");
const assert = require("node:assert/strict");

const { create } = require("../ui/workspace-find-session");
const { mapMatch, planInputReplacement } = require("../ui/workspace-find-source");

function fragment(kind, raw, mode = "agent", history = "current") {
    return {
        id: `${kind}:${mode}:${history}`,
        kind,
        scope: "document",
        parts: { prefix: "", raw, suffix: "" }
    };
}

test("Both output fragments use canonical editable search snapshots", () => {
    for (const kind of ["output-prefix", "output-suffix"]) {
        const session = create();
        const state = session.update(fragment(kind, "old\r\nOLD\nold"), "old");

        assert.equal(state.kind, kind);
        assert.equal(state.count, 3);
        assert.equal(state.search.source, "old\nOLD\nold");
        assert.equal(state.result.parts.raw, "old\r\nOLD\nold");

        const mapped = mapMatch(state.result, 1);

        assert.equal(mapped.ok, true, mapped.error);
        assert.deepEqual(mapped.regions[0], {
            region: "raw", sourceStart: 5, sourceEnd: 8, start: 4, end: 7
        });
    }
});

test("Output fragment Replace all preserves mixed physical line endings", () => {
    const session = create();

    const state = session.update(
        fragment("output-prefix", "old\r\nOLD\nold\rkeep"), "old"
    );

    const plan = planInputReplacement(state.result, "$&");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.changedCount, 3);
    assert.equal(plan.region, "raw");
    assert.equal(plan.proposedRegionSource, "$&\r\n$&\n$&\rkeep");
});

test("An entire output fragment can be replaced with empty text", () => {
    const session = create();
    const state = session.update(fragment("output-suffix", "remove"), "remove");
    const plan = planInputReplacement(state.result, "");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.changedCount, 1);
    assert.equal(plan.proposedRegionSource, "");
    assert.equal(plan.proposedSource, "");
});

test("Prefix output and suffix output do not share search snapshots", () => {
    const session = create();

    const prefix = session.update(fragment("output-prefix", "x x"), "x");

    session.move(1);

    const suffix = session.update(fragment("output-suffix", "x x"), "x");

    assert.notEqual(suffix.result, prefix.result);
    assert.equal(suffix.index, 0);
    assert.equal(suffix.kind, "output-suffix");
});

test("Fragment edits invalidate an otherwise identical search target", () => {
    const session = create();

    const before = session.update(fragment("output-prefix", "x x"), "x");
    const after = session.update(fragment("output-prefix", "changed x"), "x");

    assert.notEqual(after.result, before.result);
    assert.equal(after.count, 1);
    assert.equal(after.match.start, 8);
});

test("Output fragment identities distinguish modes and loaded executions", () => {
    const session = create();

    const first = session.update(fragment("output-prefix", "x x"), "x");

    session.move(1);

    const second = session.update(fragment("output-prefix", "x x", "shell"), "x");

    assert.equal(second.index, 0);
    assert.notEqual(second.result, first.result);

    session.move(1);

    const third = session.update(
        fragment("output-prefix", "x x", "shell", "history-1"), "x"
    );

    assert.equal(third.index, 0);
    assert.notEqual(third.result, second.result);
});

test("Output fragment case toggles retain a surviving occurrence or predecessor", () => {
    const session = create();
    const target = fragment("output-suffix", "old OLD old");

    session.update(target, "old");
    session.move(1);

    const sensitive = session.update(target, "old", true);

    assert.equal(sensitive.index, 0);
    assert.equal(sensitive.match.start, 0);

    session.move(1);

    const insensitive = session.update(target, "old", false);

    assert.equal(insensitive.index, 2);
    assert.equal(insensitive.match.start, 8);
});

test("Read-only execution output cannot produce a canonical replacement proposal", () => {
    const session = create();

    const state = session.update({
        id: "output:processed:current",
        kind: "output",
        source: "old old"
    }, "old");

    assert.equal(state.count, 2);
    assert.equal(planInputReplacement(state.result, "new").ok, false);
});