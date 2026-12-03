const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../ui/workspace-find-session");

function input(raw, id = "input:agent", scope = "document") {
    return { id, kind: "input", scope, parts: { prefix: "", raw, suffix: "" } };
}

function output(source) {
    return { id: "output:processed:current", kind: "output", source };
}

test("A surviving occurrence keeps its document position", () => {
    const session = create();
    const target = input("Hello Hello HELLO Hello");

    session.update(target, "Hello");
    session.move(1);

    const before = session.getState();
    const after = session.update(target, "Hello", true);

    assert.equal(after.index, 1);
    assert.equal(after.count, 3);
    assert.deepEqual(after.match, before.match);
});

test("A removed occurrence selects the closest preceding surviving match", () => {
    const session = create();
    const target = input("Hello Hello HELLO Hello");

    session.update(target, "Hello");
    session.move(1);
    session.move(1);

    const after = session.update(target, "Hello", true);

    assert.equal(after.index, 1);
    assert.equal(after.count, 3);
    assert.deepEqual(after.match, { start: 6, end: 11 });
});

test("The surviving occurrence receives its new ordinal index", () => {
    const session = create();
    const target = input("HELLO Hello HELLO Hello");

    session.update(target, "Hello");
    session.move(-1);

    const before = session.getState();
    const after = session.update(target, "Hello", true);

    assert.equal(before.index, 3);
    assert.equal(after.index, 1);
    assert.deepEqual(after.match, before.match);

    const insensitive = session.update(target, "Hello", false);

    assert.equal(insensitive.index, 3);
    assert.deepEqual(insensitive.match, before.match);
});

test("Multiple removed occurrences are skipped to find the predecessor", () => {
    const session = create();
    const target = input("x X X X x");

    session.update(target, "x");
    session.move(1);
    session.move(1);
    session.move(1);

    const after = session.update(target, "x", true);

    assert.equal(after.index, 0);
    assert.equal(after.match.start, 0);
});

test("Without a surviving predecessor the first remaining occurrence is selected", () => {
    const session = create();
    const target = input("HELLO Hello Hello");

    session.update(target, "Hello");

    const after = session.update(target, "Hello", true);

    assert.equal(after.index, 0);
    assert.equal(after.match.start, 6);
});

test("Removing all occurrences clears selection", () => {
    const session = create();
    const target = input("HELLO HELLO");

    session.update(target, "Hello");

    const after = session.update(target, "Hello", true);

    assert.equal(after.count, 0);
    assert.equal(after.index, -1);
    assert.equal(after.match, null);
});

test("Read-only output uses the same case-toggle navigation", () => {
    const session = create();
    const target = output("Hello Hello HELLO Hello");

    session.update(target, "Hello");
    session.move(1);
    session.move(1);

    const after = session.update(target, "Hello", true);

    assert.equal(after.index, 1);
    assert.equal(after.match.start, 6);
    assert.equal(after.kind, "output");
});

test("Case changes accompanying a target switch do not retain another document's position", () => {
    const session = create();

    session.update(input("x X x"), "x");
    session.move(-1);

    const after = session.update(input("x X x", "input:shell"), "x", true);

    assert.equal(after.index, 0);
    assert.equal(after.match.start, 0);
});

test("Changing both query and case sensitivity resets the occurrence", () => {
    const session = create();
    const target = input("hello HELLO hello");

    session.update(target, "hello");
    session.move(-1);

    const after = session.update(target, "lo", true);

    assert.equal(after.index, 0);
    assert.equal(after.match.start, 3);
});

test("Case toggle preserves occurrence in an explicitly scoped document", () => {
    const session = create();
    const target = input("x X x", "input:agent", "raw");

    session.update(target, "x");
    session.move(-1);

    const after = session.update(target, "x", true);

    assert.equal(after.index, 1);
    assert.equal(after.match.start, 4);
    assert.equal(after.result.scope, "raw");
});