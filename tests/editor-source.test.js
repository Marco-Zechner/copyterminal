const test = require("node:test");
const assert = require("node:assert/strict");

const {
    normalizeEditorText, sourceOffsetAt,
    findChangedRange, reconcileSource
} = require("../ui/editor-source");

test("unchanged textarea values preserve all original source characters", () => {
    const examples = [
        "",
        "one",
        "one\r\ntwo\r\n",
        "one\rtwo\r",
        "one\ntwo\n",
        "one\r\ntwo\rthree\n",
        "  leading\r\ntrailing  \r\n\r\n",
        "Grüße 😀\r\n\tvalue\r"
    ];

    for (const source of examples) {
        assert.equal(reconcileSource(source, normalizeEditorText(source)), source);
    }
});

test("normalized editor offsets map accurately through mixed line endings", () => {
    const source = "a\r\nb\rc\n😀";

    assert.equal(normalizeEditorText(source), "a\nb\nc\n😀");

    const expected = [0, 1, 3, 4, 5, 6, 7, 8, 9];

    for (let offset = 0; offset < expected.length; offset++) {
        assert.equal(sourceOffsetAt(source, offset), expected[offset]);
    }
});

test("invalid editor offsets and non-text input are rejected", () => {
    for (const offset of [-1, 1.5, NaN, 100, "1"]) {
        assert.throws(() => sourceOffsetAt("abc", offset), RangeError);
    }

    assert.throws(() => normalizeEditorText(null), TypeError);
    assert.throws(() => reconcileSource("text", undefined), TypeError);
});

test("ordinary text edits preserve surrounding mixed line endings", () => {
    const source = "first\r\nold\rthird\nlast\r\n";

    const updated = reconcileSource(source, "first\nnew\nthird\nlast\n");

    assert.equal(updated, "first\r\nnew\rthird\nlast\r\n");
});

test("newly typed line breaks use the original line-ending convention", () => {
    for (const eol of ["\r\n", "\r", "\n"]) {
        const source = `first${eol}second${eol}`;

        const updated = reconcileSource(source, "first\ninserted\nsecond\n");

        assert.equal(updated, `first${eol}inserted${eol}second${eol}`);
    }

    assert.equal(reconcileSource("first", "first\nsecond"), "first\nsecond");
});

test("exact clipboard line endings can be preserved in inserted content", () => {
    const source = "first\r\nlast\r\n";
    const pasted = "one\rtwo\nthree\r\n";

    const next = "first\none\ntwo\nthree\nlast\n";

    const updated = reconcileSource(source, next, {
        start: 6,
        end: 6,
        insertedText: pasted
    });

    assert.equal(updated, "first\r\n" + pasted + "last\r\n");
    assert.equal(normalizeEditorText(updated), next);
});

test("a preferred native selection disambiguates repeated content edits", () => {
    const source = "x\r\nx\rx\n";
    const next = "x\nx\n";

    const updated = reconcileSource(source, next, {
        start: 0,
        end: 2
    });

    assert.equal(updated, "x\rx\n");

    const laterEdit = reconcileSource(source, next, {
        start: 4,
        end: 6
    });

    assert.equal(laterEdit, "x\r\nx\r");
});

test("invalid selection hints fall back to textual change detection", () => {
    const source = "first\r\nold\r\nlast";

    const next = "first\nnew\nlast";

    for (const options of [
        { start: -1, end: 3 },
        { start: 5, end: 2 },
        { start: 0, end: 1 },
        { start: 100, end: 200 }
    ]) {
        assert.equal(reconcileSource(source, next, options), "first\r\nnew\r\nlast");
    }

    assert.deepEqual(findChangedRange("abcdef", "abXYZef"), {
        start: 2,
        end: 4,
        nextEnd: 5
    });
});

test("deleting text between CR and LF retains two separate logical breaks", () => {
    const source = "a\rb\nc";
    const next = "a\n\nc";

    const updated = reconcileSource(source, next, {
        start: 2,
        end: 3
    });

    assert.equal(updated, "a\r\n\nc");
    assert.equal(normalizeEditorText(updated), next);
});

test("significant whitespace, trailing blanks and final-newline edits are preserved", () => {
    assert.equal(
        reconcileSource("  old  \r\n\tlast\r\n", "  new  \n\tlast\n"),
        "  new  \r\n\tlast\r\n"
    );

    assert.equal(reconcileSource("line\r\n", "line"), "line");
    assert.equal(reconcileSource("line", "line\n"), "line\n");

    assert.equal(
        reconcileSource("line\r\n", "line\n\n\n"),
        "line\r\n\r\n\r\n"
    );

    assert.equal(reconcileSource("all\r\ncontent", ""), "");
});

test("large documents retain unchanged prefix and suffix source exactly", () => {
    const prefix = "unchanged prefix\r\n".repeat(10000);
    const suffix = "\runchanged suffix\n".repeat(10000);
    const source = prefix + "OLD" + suffix;

    const next = normalizeEditorText(prefix + "NEW" + suffix);

    const updated = reconcileSource(source, next);

    assert.equal(updated, prefix + "NEW" + suffix);
});