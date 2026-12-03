const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../ui/workspace-find-session");

function input(raw) {
    return {
        id: "input:shell",
        kind: "input",
        parts: { prefix: "", raw, suffix: "" }
    };
}

test("Post-replacement navigation selects the next occurrence after the inserted text", () => {
    const session = create();

    session.update(input("a a a"), "a");
    session.update(input("aaa a a"), "a");

    const next = session.selectAtOrAfter(3);

    assert.equal(next.index, 3);
    assert.deepEqual(next.match, { start: 4, end: 5 });
});

test("Replacement navigation wraps when no later occurrence remains", () => {
    const session = create();

    session.update(input("a a replaced"), "a");

    const next = session.selectAtOrAfter(12);

    assert.equal(next.index, 0);
    assert.deepEqual(next.match, { start: 0, end: 1 });
});

test("Deletion may reveal a new occurrence at the same offset", () => {
    const session = create();

    session.update(input("aba"), "a");

    assert.equal(session.selectAtOrAfter(0).index, 0);

    session.update(input("ba"), "a");

    assert.equal(session.selectAtOrAfter(0).match.start, 1);
});

test("Navigation after replacing all occurrences remains empty", () => {
    const session = create();

    session.update(input("new new"), "old");

    const next = session.selectAtOrAfter(0);

    assert.equal(next.index, -1);
    assert.equal(next.match, null);
});

test("Invalid post-replacement navigation offsets are rejected", () => {
    const session = create();

    session.update(input("abc"), "a");

    for (const offset of [-1, 0.5, NaN, Infinity, "0"]) {
        assert.throws(() => session.selectAtOrAfter(offset), RangeError);
    }
});