const test = require("node:test");
const assert = require("node:assert/strict");

const { createLineSplitter, DEFAULT_MAX_BUFFERED_CHARS } = require("../agent/modules/text/line-splitter");

function split(chunks, maxBufferedChars = DEFAULT_MAX_BUFFERED_CHARS) {
    const fragments = [];

    const splitter = createLineSplitter({
        maxBufferedChars,
        onFragment: fragment => fragments.push(fragment)
    });

    for (const chunk of chunks) {
        splitter.write(chunk);

        // The only extra buffered character may be a pending CR.
        assert.ok(splitter.getBufferedChars() <= maxBufferedChars + 1);
    }

    splitter.flush();

    assert.equal(splitter.getBufferedChars(), 0);

    return fragments;
}

function reconstruct(fragments) {
    return fragments.map(fragment => fragment.text + fragment.ending).join("");
}

function logicalLines(fragments) {
    const lines = [];
    let text = "";

    for (const fragment of fragments) {
        text += fragment.text;

        if (fragment.final) {
            lines.push({ text, ending: fragment.ending });
            text = "";
        }
    }

    return lines;
}

test("line splitter preserves LF, CRLF, CR and partial final lines", () => {
    const source = "first\r\nsecond\nthird\rfourth";

    const fragments = split([source]);

    assert.deepEqual(logicalLines(fragments), [
        { text: "first", ending: "\r\n" },
        { text: "second", ending: "\n" },
        { text: "third", ending: "\r" },
        { text: "fourth", ending: "" }
    ]);

    assert.equal(reconstruct(fragments), source);
});

test("CRLF can span chunks without creating an additional empty line", () => {
    const fragments = split(["Hello\r", "", "\nWorld", "!\nLast"]);

    assert.deepEqual(logicalLines(fragments), [
        { text: "Hello", ending: "\r\n" },
        { text: "World!", ending: "\n" },
        { text: "Last", ending: "" }
    ]);
});

test("empty input produces no fragments", () => {
    assert.deepEqual(split([]), []);
    assert.deepEqual(split(["", "", ""]), []);
});

test("consecutive empty lines retain their original endings", () => {
    const fragments = split(["\n\r", "\n\r", "\n\n"]);

    assert.deepEqual(logicalLines(fragments), [
        { text: "", ending: "\n" },
        { text: "", ending: "\r\n" },
        { text: "", ending: "\r\n" },
        { text: "", ending: "\n" }
    ]);
});

test("every two-part chunk partition reconstructs the original logical lines", () => {
    const source = "\r\nfirst\r\n\rsecond\n\nthird\rfinal\r";
    const expected = logicalLines(split([source]));

    for (let i = 0; i <= source.length; i++) {
        const fragments = split([source.slice(0, i), source.slice(i)]);

        assert.equal(reconstruct(fragments), source, `Partition ${i}`);
        assert.deepEqual(logicalLines(fragments), expected, `Partition ${i}`);
    }
});

test("single-character chunks reconstruct Unicode content", () => {
    const source = "A\u{1F642}B\r\nGreek: \u03B1\u03B2\nFinal";

    // split("") also separates surrogate pairs, as arbitrary JS
    // string chunk boundaries can do.
    const fragments = split(source.split(""), 3);

    assert.equal(reconstruct(fragments), source);
    assert.deepEqual(logicalLines(fragments), logicalLines(split([source])));
});

test("oversized lines use bounded fragments without synthetic line breaks", () => {
    const fragments = split(["abcdefghijk\nnext"], 4);

    assert.deepEqual(fragments, [
        { text: "abcd", ending: "", continued: false, final: false },
        { text: "efgh", ending: "", continued: true, final: false },
        { text: "ijk", ending: "\n", continued: true, final: true },
        { text: "next", ending: "", continued: false, final: true }
    ]);

    assert.equal(reconstruct(fragments), "abcdefghijk\nnext");
});

test("exact buffer boundaries preserve final fragment and ending", () => {
    for (const source of ["abcd", "abcd\n", "abcd\r\n", "abcdefgh\r"]) {
        const fragments = split(source.split(""), 4);

        assert.equal(reconstruct(fragments), source);
        assert.equal(fragments.filter(fragment => fragment.final).length, 1);
        assert.ok(fragments.every(fragment => fragment.text.length <= 4));
    }
});

test("large input chunks do not exceed the configured line buffer", () => {
    const source = "x".repeat(1024 * 1024) + "\r\n";

    const fragments = split([source], 4096);

    assert.equal(reconstruct(fragments), source);
    assert.equal(fragments.length, 256);
    assert.ok(fragments.every(fragment => fragment.text.length <= 4096));
    assert.equal(fragments.at(-1).ending, "\r\n");
    assert.equal(fragments.at(-1).final, true);
});

test("oversized lines remain correct across different chunk boundaries", () => {
    const source = "abcdefghijklmnop\r\n123456789\nlast";
    const expected = logicalLines(split([source]));

    for (let i = 0; i <= source.length; i++) {
        const fragments = split([source.slice(0, i), source.slice(i)], 4);

        assert.equal(reconstruct(fragments), source);
        assert.deepEqual(logicalLines(fragments), expected);
    }
});

test("flush is idempotent and resets logical line continuation", () => {
    const fragments = [];
    const splitter = createLineSplitter({
        maxBufferedChars: 4,
        onFragment: fragment => fragments.push(fragment)
    });

    splitter.write("abcdef");
    splitter.flush();
    splitter.flush();

    assert.equal(fragments.length, 2);
    assert.equal(fragments[1].final, true);
    assert.equal(fragments[1].ending, "");

    splitter.write("new\n");
    splitter.flush();

    assert.deepEqual(fragments[2], {
        text: "new",
        ending: "\n",
        continued: false,
        final: true
    });

    assert.equal(reconstruct(fragments), "abcdefnew\n");
});

test("flush resolves a trailing CR before a new tool begins", () => {
    const fragments = [];
    const splitter = createLineSplitter({
        onFragment: fragment => fragments.push(fragment)
    });

    splitter.write("first\r");
    splitter.flush();

    splitter.write("\nsecond");
    splitter.flush();

    assert.deepEqual(logicalLines(fragments), [
        { text: "first", ending: "\r" },
        { text: "", ending: "\n" },
        { text: "second", ending: "" }
    ]);

    assert.equal(reconstruct(fragments), "first\r\nsecond");
});

test("invalid splitter configuration and non-text input fail explicitly", () => {
    assert.throws(() => createLineSplitter(), /callback/);

    for (const value of [0, -1, 1.5, Infinity, NaN, "100"]) {
        assert.throws(() => createLineSplitter({
            maxBufferedChars: value,
            onFragment() {}
        }), /positive safe integer/);
    }

    const splitter = createLineSplitter({ onFragment() {} });

    assert.throws(() => splitter.write(null), /must be text/);
    assert.throws(() => splitter.write(Buffer.from("text")), /must be text/);
});