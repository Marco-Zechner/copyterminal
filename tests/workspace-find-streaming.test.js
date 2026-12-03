const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../ui/workspace-find-session");

function output(source, id = "output:raw:current") {
    return { kind: "output", source, id };
}

test("An existing match survives an ordinary streaming addition", () => {
    const session = create();

    session.update(output("needle\nneedle\n"), "needle");
    session.move(1);

    const before = session.getState();

    const after = session.update(
        output("needle\nneedle\nneedle\n"), "needle"
    );

    assert.equal(after.index, before.index);
    assert.deepEqual(after.match, before.match);
    assert.equal(after.count, 3);
});

test("An explicitly mapped display range can restore a shifted occurrence", () => {
    const session = create();

    session.update(output("prefix needle needle"), "needle");
    session.move(1);

    assert.equal(session.getState().match.start, 14);

    session.update(output("needle needle"), "needle");

    const restored = session.selectExactRange(7, 13);

    assert.equal(restored.index, 1);
    assert.deepEqual(restored.match, { start: 7, end: 13 });
});

test("Exact restoration does not jump to an approximate neighbouring match", () => {
    const session = create();

    session.update(output("needle needle needle"), "needle");
    session.move(1);

    const before = session.getState();

    const after = session.selectExactRange(8, 14);

    assert.equal(after.index, before.index);
    assert.deepEqual(after.match, before.match);
});

test("Exact restoration requires both matching range boundaries", () => {
    const session = create();

    session.update(output("needle needle"), "needle");

    const restored = session.selectExactRange(7, 12);

    assert.equal(restored.index, 0);
});

test("Exact restoration cannot create a selection in an empty result", () => {
    const session = create();

    session.update(output("unrelated"), "needle");

    const restored = session.selectExactRange(0, 6);

    assert.equal(restored.index, -1);
    assert.equal(restored.match, null);
});

test("Exact restoration rejects invalid offsets", () => {
    const session = create();

    session.update(output("needle"), "needle");

    for (const [start, end] of [
        [-1, 6], [0, 0], [3, 2], [0.5, 6],
        [0, Infinity], ["0", 6], [0, NaN]
    ]) {
        assert.throws(() => session.selectExactRange(start, end), RangeError);
    }
});

test("Output view changes discard previously selected match positions", () => {
    const session = create();

    session.update(output("needle needle"), "needle");
    session.move(1);

    const next = session.update(
        output("needle needle", "output:processed:current"), "needle"
    );

    assert.equal(next.index, 0);
    assert.equal(next.targetId, "output:processed:current");
});

test("Returning to an unchanged output identity reuses its search snapshot", () => {
    const session = create();

    const before = session.update(output("needle needle"), "needle");

    session.selectExactRange(7, 13);

    const after = session.update(output("needle needle"), "needle");

    assert.equal(after.result, before.result);
    assert.equal(after.index, 1);
});