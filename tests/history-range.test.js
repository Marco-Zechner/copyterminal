const test = require("node:test");
const assert = require("node:assert/strict");

const { lineRange } = require("../ui/history-range");

test("Single-line ranges locate their original row", () => {
    const text = "First\nSecond\nThird";

    assert.deepEqual(lineRange(text, 0, 5), { first: 0, last: 0 });
    assert.deepEqual(lineRange(text, 6, 12), { first: 1, last: 1 });
    assert.deepEqual(lineRange(text, 13, 18), { first: 2, last: 2 });
});

test("A trailing selected newline does not highlight the following row", () => {
    const text = "First\nSecond\nThird";

    assert.deepEqual(lineRange(text, 0, 6), { first: 0, last: 0 });
    assert.deepEqual(lineRange(text, 6, 13), { first: 1, last: 1 });
});

test("Multiline ranges include every participating row", () => {
    const text = "First\nSecond\nThird";

    assert.deepEqual(lineRange(text, 2, 15), { first: 0, last: 2 });
    assert.deepEqual(lineRange(text, 7, 18), { first: 1, last: 2 });
});

test("Empty physical lines can be selected through their newline", () => {
    const text = "First\n\n\nLast";

    assert.deepEqual(lineRange(text, 6, 7), { first: 1, last: 1 });
    assert.deepEqual(lineRange(text, 6, 8), { first: 1, last: 2 });
});

test("UTF-16 offsets and tabs do not change row calculations", () => {
    const text = "😀\tFirst\n😀\tSecond";

    const start = text.indexOf("Second");

    assert.deepEqual(lineRange(text, start, text.length),
        { first: 1, last: 1 });
});

test("Invalid and empty ranges cannot generate visual highlights", () => {
    for (const [start, end] of [
        [-1, 2], [1, 1], [2, 1], [0, 4], [0.5, 2], [0, Infinity]
    ]) {
        assert.equal(lineRange("abc", start, end), null);
    }

    assert.equal(lineRange(null, 0, 1), null);
});

test("Large outputs remain independently navigable beyond highlighting limits", () => {
    const line = "x".repeat(100) + "\n";
    const text = line.repeat(10000);
    const start = line.length * 9990;

    assert.deepEqual(lineRange(text, start, text.length), {
        first: 9990, last: 9999
    });
});