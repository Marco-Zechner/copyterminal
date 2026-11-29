const test = require("node:test");
const assert = require("node:assert/strict");

const { tokenizeAnsi, applySgr, MAX_TOKENS } = require("../ui/ansi-highlight");
const { flattenTokens } = require("../ui/highlight-projection");

const ESC = "\x1b";
const CSI = ESC + "[";

function tokenize(text, initialForeground = null) {
    const result = tokenizeAnsi(text, initialForeground);

    assert.ok(result);
    assert.equal(flattenTokens(result.tokens), text);

    return result;
}

test("Ordinary output remains plain text", () => {
    const text = "An error occurred in this example.\r\nUnicode 😀";

    assert.deepEqual(tokenize(text), {
        tokens: [text], foreground: null
    });
});

test("Basic foreground colors apply until reset", () => {
    const source = CSI + "31mRed" + CSI + "32mGreen" + CSI + "0mNormal";

    const { tokens, foreground } = tokenize(source);

    assert.deepEqual(tokens, [
        { type: "ansi-control", content: CSI + "31m" },
        { type: "ansi-fg-31", content: "Red" },
        { type: "ansi-control", content: CSI + "32m" },
        { type: "ansi-fg-32", content: "Green" },
        { type: "ansi-control", content: CSI + "0m" },
        "Normal"
    ]);

    assert.equal(foreground, null);
});

test("All sixteen foreground colors are recognized", () => {
    for (const code of [
        30, 31, 32, 33, 34, 35, 36, 37,
        90, 91, 92, 93, 94, 95, 96, 97
    ]) {
        const result = tokenize(CSI + code + "mX");

        assert.equal(result.tokens[1].type, `ansi-fg-${code}`);
        assert.equal(result.foreground, code);
    }
});

test("ANSI foreground styling persists across physical line endings", () => {
    const text = CSI + "94mFirst\r\nSecond\nThird\rFourth";

    const result = tokenize(text);

    assert.equal(result.tokens[1].type, "ansi-fg-94");
    assert.equal(result.tokens[1].content, "First\r\nSecond\nThird\rFourth");
    assert.equal(result.foreground, 94);
});

test("An initial foreground state can be resumed and reset", () => {
    const result = tokenize("First" + CSI + "39mSecond", 32);

    assert.deepEqual(result.tokens, [
        { type: "ansi-fg-32", content: "First" },
        { type: "ansi-control", content: CSI + "39m" },
        "Second"
    ]);

    assert.equal(result.foreground, null);
});

test("Empty SGR parameters reset the foreground", () => {
    assert.equal(applySgr("", 31), null);
    assert.equal(applySgr("0", 32), null);
    assert.equal(applySgr("1;91", null), 91);
    assert.equal(applySgr("31;0;36", null), 36);
});

test("Unsupported extended colors never interpret RGB components as independent commands", () => {
    assert.equal(applySgr("38;2;31;32;33", null), null);
    assert.equal(applySgr("48;5;91", 32), 32);
    assert.equal(applySgr("38:2:31:32:33", null), null);
    assert.equal(applySgr("58;5;31", null), null);
});

test("Cursor movement and screen clearing do not alter output text", () => {
    const source = "Before" + CSI + "2J" + CSI + "5A" + "After";

    const result = tokenize(source);

    assert.deepEqual(result.tokens, [
        "Before",
        { type: "ansi-control", content: CSI + "2J" },
        { type: "ansi-control", content: CSI + "5A" },
        "After"
    ]);
});

test("OSC hyperlinks remain inert text including embedded color sequences", () => {
    const osc = ESC + "]8;;https://example.com/" + CSI + "31m" + "\x07";

    const result = tokenize(osc + "Ordinary text");

    assert.deepEqual(result.tokens, [
        { type: "ansi-control", content: osc },
        "Ordinary text"
    ]);

    assert.equal(result.foreground, null);
});

test("Device-control strings do not interpret embedded SGR sequences", () => {
    const control = ESC + "P" + CSI + "91mcontent" + ESC + "\\";

    const result = tokenize(control + "Normal");

    assert.deepEqual(result.tokens, [
        { type: "ansi-control", content: control },
        "Normal"
    ]);
});

test("Eight-bit control sequence introducers preserve exact text", () => {
    const source = "\u009b32mGreen\u009b0mNormal";

    const result = tokenize(source);

    assert.equal(result.tokens[1].type, "ansi-fg-32");
    assert.equal(result.tokens.at(-1), "Normal");
});

test("Incomplete and malformed control sequences are never lost", () => {
    for (const text of [
        ESC,
        CSI,
        CSI + "31",
        ESC + "]8;;unfinished",
        ESC + "Punfinished",
        CSI + "\nHello",
        CSI + ESC + "[32mNext"
    ]) {
        tokenize(text);
    }
});

test("ANSI token expansion is bounded", () => {
    const text = (CSI + "31mX").repeat(MAX_TOKENS);

    assert.equal(tokenizeAnsi(text), null);
});