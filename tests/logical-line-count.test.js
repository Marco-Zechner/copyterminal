const test = require("node:test");
const assert = require("node:assert/strict");
const { countLogicalLines } = require("../agent/tools/logical-line-count");
const { splitTextLines } = require("../agent/tools/text-utils");

test("Logical line counting handles empty and terminated lines", () => {
    const cases = [
        ["", 0],
        ["a", 1],
        ["\n", 1],
        ["\r", 1],
        ["\r\n", 1],
        ["\n\n", 2],
        ["\r\r", 2],
        ["\r\n\r\n", 2],
        ["a\nb", 2],
        ["a\nb\n", 2],
        ["a\rb\r", 2],
        ["a\r\nb\r\n", 2],
        ["a\r\nb\rc\n", 3],
        ["\na\n\n", 3],
        ["\r\r\n", 2],
        ["\n\r", 2],
        ["\r\n\r", 2],
        ["世界\r\nGrüße\n😀", 3],
        ["\t  ", 1],
        ["\u2028", 1],
        ["\u2029", 1],
        ["a\n\u2028", 2]
    ];

    for (const [source, expected] of cases) {
        assert.equal(countLogicalLines(source), expected, JSON.stringify(source));
        assert.equal(countLogicalLines(source), splitTextLines(source).length);
    }
});

test("Shared counter matches read line semantics across mixed separators", () => {
    const alphabet = ["a", "\r", "\n", "世", "\u2028"];

    function verify(source, remaining) {
        assert.equal(countLogicalLines(source), splitTextLines(source).length,
            JSON.stringify(source));

        if (remaining === 0) return;

        for (const character of alphabet) {
            verify(source + character, remaining - 1);
        }
    }

    verify("", 6);
});

test("Logical line counting handles large dense and unterminated text", () => {
    assert.equal(countLogicalLines("x".repeat(1024 * 1024)), 1);
    assert.equal(countLogicalLines("\n".repeat(1024 * 1024)), 1024 * 1024);
    assert.equal(countLogicalLines("\r\n".repeat(512 * 1024)), 512 * 1024);
});

test("Logical line counter rejects non-text arguments", () => {
    for (const value of [undefined, null, 123, [], {}, Buffer.from("text")]) {
        assert.throws(() => countLogicalLines(value), TypeError);
    }
});