const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../ui/workspace-find-session");

function input(raw, id = "input:agent", prefix = "", suffix = "") {
    return { id, kind: "input", parts: { prefix, raw, suffix } };
}

function output(source, id = "output:processed:current") {
    return { id, kind: "output", source };
}

test("A new search session has no selected occurrence", () => {
    const state = create().getState();

    assert.equal(state.count, 0);
    assert.equal(state.index, -1);
    assert.equal(state.match, null);
});

test("Input search uses the complete normalized canonical document", () => {
    const session = create();
    const state = session.update(input("token\r\nbody", "input:agent", "token", "token"), "token");

    assert.equal(state.count, 3);
    assert.equal(state.index, 0);
    assert.equal(state.kind, "input");
    assert.equal(state.result.source, "token\ntoken\r\nbody\ntoken");
});

test("Navigation wraps in both directions", () => {
    const session = create();

    session.update(input("x x x"), "x");

    assert.equal(session.move(1).index, 1);
    assert.equal(session.move(1).index, 2);
    assert.equal(session.move(1).index, 0);
    assert.equal(session.move(-1).index, 2);
});

test("Navigation without matches does not create an invalid index", () => {
    const session = create();

    session.update(input("abc"), "missing");

    assert.equal(session.move(1).index, -1);
    assert.equal(session.move(-1).match, null);
    assert.throws(() => session.move(0), RangeError);
});

test("Identical refreshes reuse the existing search snapshot", () => {
    const session = create();

    const first = session.update(input("x x"), "x");

    session.move(1);

    const refreshed = session.update(input("x x"), "x");

    assert.equal(refreshed.result, first.result);
    assert.equal(refreshed.index, 1);
});

test("A streaming addition retains the selected existing occurrence", () => {
    const session = create();

    session.update(output("x x"), "x");
    session.move(1);

    const refreshed = session.update(output("x x x x"), "x");

    assert.equal(refreshed.count, 4);
    assert.equal(refreshed.index, 1);
    assert.deepEqual(refreshed.match, { start: 2, end: 3 });
});

test("A removed match does not leave an obsolete active index", () => {
    const session = create();

    session.update(input("x x x"), "x");
    session.move(-1);

    const state = session.update(input("x"), "x");

    assert.equal(state.count, 1);
    assert.equal(state.index, 0);
});

test("Changing input mode resets the selected occurrence even with identical text", () => {
    const session = create();

    session.update(input("x x", "input:agent"), "x");
    session.move(1);

    const state = session.update(input("x x", "input:shell"), "x");

    assert.equal(state.targetId, "input:shell");
    assert.equal(state.index, 0);
});

test("Changing the output representation resets its search target", () => {
    const session = create();

    session.update(output("x x", "output:raw:current"), "x");
    session.move(1);

    const state = session.update(output("x x", "output:processed:current"), "x");

    assert.equal(state.targetId, "output:processed:current");
    assert.equal(state.index, 0);
});

test("Changing the historical output identity resets its selection", () => {
    const session = create();

    session.update(output("x x", "output:raw:history-1"), "x");
    session.move(1);

    assert.equal(session.update(output("x x", "output:raw:history-2"), "x").index, 0);
});

test("Switching from input to output discards the input search snapshot", () => {
    const session = create();

    const first = session.update(input("x x"), "x");
    const next = session.update(output("x x"), "x");

    assert.notEqual(next.result, first.result);
    assert.equal(next.kind, "output");
    assert.equal(next.result.source, "x x");
    assert.equal(next.result.parts, undefined);
});

test("Case changes preserve the occurrence while query changes reset navigation", () => {
    const session = create();

    session.update(input("x X x"), "x");
    session.move(-1);

    const sensitive = session.update(input("x X x"), "x", true);

    assert.equal(sensitive.count, 2);
    assert.equal(sensitive.index, 1);
    assert.deepEqual(sensitive.match, { start: 4, end: 5 });

    const changed = session.update(input("x X x"), "X", true);

    assert.equal(changed.count, 1);
    assert.equal(changed.index, 0);
    assert.equal(changed.match.start, 2);
});

test("A changed region arrangement cannot reuse a stale source projection", () => {
    const session = create();

    const first = session.update(input("x", "input:agent", "x"), "x");
    const next = session.update(input("x\nx"), "x");

    assert.equal(first.result.source, next.result.source);
    assert.notEqual(first.result, next.result);
    assert.equal(next.result.parts.prefix, "");
    assert.equal(next.result.parts.raw, "x\nx");
});

test("Mutating caller-owned input parts cannot change a captured snapshot", () => {
    const session = create();
    const target = input("abc abc");

    const first = session.update(target, "abc");

    target.parts.raw = "abc";

    const second = session.update(target, "abc");

    assert.equal(first.count, 2);
    assert.equal(second.count, 1);
    assert.notEqual(first.result, second.result);
});

test("Oversized documents expose an error instead of stale matches", () => {
    const session = create();

    session.update(output("x x"), "x");

    const state = session.update(output("x".repeat(5_000_001)), "x");

    assert.equal(state.count, 0);
    assert.equal(state.index, -1);
    assert.match(state.error, /limit/);
});

test("Reset releases the previous result and navigation state", () => {
    const session = create();

    session.update(input("abc abc"), "abc");
    session.move(1);
    session.reset();

    const state = session.getState();

    assert.equal(state.result, null);
    assert.equal(state.targetId, null);
    assert.equal(state.query, "");
    assert.equal(state.index, -1);
});