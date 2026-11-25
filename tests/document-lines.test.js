const test = require("node:test");
const assert = require("node:assert/strict");
const { projectSources, getLineNumberLayout } = require("../ui/highlight-projection");

function layout(prefix = "", raw = "", suffix = "") {
    return getLineNumberLayout(projectSources({ prefix, raw, suffix }));
}

function firstLines(result) {
    return Object.values(result.regions).map(region => region.firstLine);
}

test("virtual separators create consecutive logical line numbers", () => {
    const result = layout("@agent-start", "~~:echo hello\n~~:git status", "@agent-end");

    assert.deepEqual(firstLines(result), [1, 2, 4]);

    assert.deepEqual(result.regions, {
        prefix: { firstLine: 1, lastLine: 1, lineCount: 1, unnumberedRows: [] },
        raw: { firstLine: 2, lastLine: 3, lineCount: 2, unnumberedRows: [] },
        suffix: { firstLine: 4, lastLine: 4, lineCount: 1, unnumberedRows: [] }
    });

    assert.equal(result.digits, 2);
});

test("explicit trailing line endings do not create extra logical lines", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
        const result = layout("prefix" + ending, "raw" + ending, "suffix");

        assert.deepEqual(firstLines(result), [1, 2, 3]);

        assert.equal(result.regions.prefix.lastLine, 2);
        assert.equal(result.regions.raw.lastLine, 3);
        assert.equal(result.regions.suffix.lastLine, 3);
    }
});

test("leading line breaks and intentional blank lines retain their positions", () => {
    const result = layout("prefix\n\n", "\nraw\n", "\nsuffix");

    assert.deepEqual(firstLines(result), [1, 3, 5]);

    assert.equal(result.regions.prefix.lastLine, 3);
    assert.equal(result.regions.raw.lastLine, 5);
    assert.equal(result.regions.suffix.lastLine, 6);
});

test("split CRLF sequences retain their overlapping logical line coordinates", () => {
    const result = layout("prefix\r", "\nraw\r", "\nsuffix");

    assert.deepEqual(firstLines(result), [1, 1, 2]);

    assert.equal(result.regions.prefix.lastLine, 2);
    assert.equal(result.regions.raw.lastLine, 3);
    assert.equal(result.regions.suffix.lastLine, 3);
});

test("empty editors do not introduce additional logical source lines", () => {
    assert.deepEqual(firstLines(layout()), [1, 1, 1]);
    assert.deepEqual(firstLines(layout("", "raw", "")), [1, 1, 1]);
    assert.deepEqual(firstLines(layout("prefix", "", "suffix")), [1, 1, 2]);
    assert.deepEqual(firstLines(layout("", "", "suffix")), [1, 1, 1]);

    const result = layout("prefix\n", "", "suffix");

    assert.deepEqual(firstLines(result), [1, 2, 2]);

    assert.deepEqual(result.regions.raw, {
        firstLine: 2, lastLine: 2, lineCount: 1, unnumberedRows: [0]
    });
});

function labels(result) {
    return Object.fromEntries(Object.entries(result.regions).map(([key, region]) => [
        key,
        Array.from({ length: region.lineCount }, (_, i) =>
            region.unnumberedRows.includes(i) ? "-" : region.firstLine + i)
    ]));
}

test("trailing boundary rows do not duplicate the following region's line number", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
        assert.deepEqual(labels(layout("prefix" + ending, "raw" + ending, "suffix")), {
            prefix: [1, "-"],
            raw: [2, "-"],
            suffix: [3]
        });
    }
});

test("multiple trailing newlines retain actual intentional blank lines", () => {
    assert.deepEqual(labels(layout("prefix\n\n", "raw\n\n", "suffix")), {
        prefix: [1, 2, "-"],
        raw: [3, 4, "-"],
        suffix: [5]
    });
});

test("leading newlines remain numbered even at editor boundaries", () => {
    assert.deepEqual(labels(layout("prefix\n\n", "\nraw\n", "\nsuffix")), {
        prefix: [1, 2, "-"],
        raw: [3, 4, "-"],
        suffix: [5, 6]
    });
});

test("empty input regions display only a dash", () => {
    assert.deepEqual(labels(layout()), {
        prefix: ["-"],
        raw: ["-"],
        suffix: ["-"]
    });

    assert.deepEqual(labels(layout("", "first\nsecond", "")), {
        prefix: ["-"],
        raw: [1, 2],
        suffix: ["-"]
    });

    assert.deepEqual(labels(layout("prefix", "", "suffix")), {
        prefix: [1],
        raw: ["-"],
        suffix: [2]
    });
});

test("the final real document line remains numbered after a trailing newline", () => {
    assert.deepEqual(labels(layout("", "raw\n", "")), {
        prefix: ["-"],
        raw: [1, 2],
        suffix: ["-"]
    });
});

test("split CRLF sequences display every logical line exactly once", () => {
    assert.deepEqual(labels(layout("prefix\r", "\nraw\r", "\nsuffix")), {
        prefix: [1, "-"],
        raw: ["-", 2, "-"],
        suffix: ["-", 3]
    });
});

test("newline-only regions contribute actual logical blank lines", () => {
    assert.deepEqual(labels(layout("\n", "\n", "suffix")), {
        prefix: [1, "-"],
        raw: [2, "-"],
        suffix: [3]
    });
});

test("every logical document line is displayed exactly once across representative combinations", () => {
    const samples = ["", "a", "a\n", "a\n\n", "\n", "\r", "\r\n", "\nb", "b\r"];

    for (const prefix of samples) {
        for (const raw of samples) {
            for (const suffix of samples) {
                const document = projectSources({ prefix, raw, suffix });
                const actual = Object.values(labels(getLineNumberLayout(document)))
                    .flat().filter(value => value !== "-");

                const expected = document.text.length
                    ? Array.from({ length: document.text.split("\n").length }, (_, i) => i + 1)
                    : [];

                assert.deepEqual(actual, expected, JSON.stringify({ prefix, raw, suffix }));
            }
        }
    }
});

test("all regions reserve a gutter wide enough for the largest line number", () => {
    const prefix = Array(98).fill("prefix").join("\n");

    const result = layout(prefix, "raw", "suffix");

    assert.deepEqual(firstLines(result), [1, 99, 100]);
    assert.equal(result.digits, 3);

    const smaller = layout("prefix", "raw", "suffix");

    assert.equal(smaller.digits, 2);
});