const test = require("node:test");
const assert = require("node:assert/strict");

const { createLineSplitter } = require("../agent/modules/text/line-splitter");
const { createBlankCompressor } = require("../agent/modules/text/blank-compressor");

const {
    MAX_BLANK_GROUP_LINES,
    escapeLiteral,
    encodeBlankRun
} = require("../agent/modules/text/compression-format");

const { decodeCompression } = require("./helpers/decode-compression");

function fixture(maxBufferedChars = 64 * 1024) {
    const records = [];

    const compressor = createBlankCompressor({
        onRecord(record) {
            records.push(escapeLiteral(record));
        }
    });

    const splitter = createLineSplitter({
        maxBufferedChars,
        onFragment(fragment) {
            compressor.write({ kind: "content", ...fragment });
            assert.ok(compressor.getBufferedLines() < MAX_BLANK_GROUP_LINES);
        }
    });

    function flush() {
        splitter.flush();
        compressor.flush();
    }

    function text() {
        return records.map(record => record.text + record.ending).join("");
    }

    return { records, compressor, splitter, flush, text };
}

function compress(chunks, maxBufferedChars) {
    const f = fixture(maxBufferedChars);

    for (const chunk of chunks) {
        f.splitter.write(chunk);
    }

    f.flush();

    assert.equal(f.compressor.getBufferedLines(), 0);
    assert.equal(f.splitter.getBufferedChars(), 0);

    return f;
}

test("zero to five empty lines are preserved without compression", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
        for (let count = 0; count <= 5; count++) {
            const original = "first" + ending + ending.repeat(count) + "last";
            const f = compress([original]);

            assert.equal(f.text(), original);
            assert.equal(decodeCompression(f.text()), original);
        }
    }
});

test("six or more empty lines produce a structural compression marker", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
        for (const count of [6, 7, 20, 200]) {
            const original = "first" + ending + ending.repeat(count) + "last";
            const f = compress([original]);

            assert.equal(f.text(), `first${ending}[BLANK_LINES count=${count}]${ending}last`);

            const marker = f.records.find(record => record.kind === "structural");

            assert.equal(marker.final, true);
            assert.equal(marker.continued, false);
            assert.equal(decodeCompression(f.text()), original);
        }
    }
});

test("mixed line endings remain exactly reconstructable", () => {
    const endings = ["\r\n", "\n", "\r", "\r\n", "\r", "\r\n"];
    const original = "first\n" + endings.join("") + "last";

    const f = compress([original]);

    assert.equal(f.text(), 'first\n[BLANK_LINES count=6 endings="CLRCRC"]\nlast');
    assert.equal(decodeCompression(f.text()), original);
});

test("whitespace-only lines interrupt empty-line runs", () => {
    const original = "first\n" + "\n".repeat(5) +
        " \t\n" + "\n".repeat(5) + "   \nlast";

    const f = compress([original]);

    assert.equal(f.text(), original);
    assert.doesNotMatch(f.text(), /BLANK_LINES/);
});

test("leading and trailing runs are flushed without extra logical lines", () => {
    const original = "\n".repeat(7) + "middle\n" + "\n".repeat(9);
    const f = compress([original]);

    assert.equal(f.text(), "[BLANK_LINES count=7]\nmiddle\n[BLANK_LINES count=9]\n");
    assert.equal(decodeCompression(f.text()), original);

    const empty = compress(["", ""]);

    assert.equal(empty.text(), "");
    assert.equal(empty.records.length, 0);
});

test("blank-line compression does not cross tool boundaries", () => {
    const f = fixture();

    f.splitter.write("\n".repeat(4));
    f.flush();

    const first = f.text();

    assert.equal(first, "\n".repeat(4));

    f.splitter.write("\n".repeat(4));
    f.flush();

    assert.equal(f.text(), "\n".repeat(8));
    assert.doesNotMatch(f.text(), /BLANK_LINES/);

    f.flush();

    assert.equal(f.text(), "\n".repeat(8));
});

test("long empty-line runs use bounded compression groups", () => {
    const count = MAX_BLANK_GROUP_LINES * 2 + 5;
    const original = "\n".repeat(count);

    const f = compress([original]);

    const marker = `[BLANK_LINES count=${MAX_BLANK_GROUP_LINES}]\n`;

    assert.equal(f.text(), marker + marker + "\n".repeat(5));
    assert.equal(decodeCompression(f.text()), original);
});

test("oversized fragments are not mistaken for empty lines", () => {
    const original = "abcdefghij\n" + "\n".repeat(6) + "last";
    const f = compress([original], 2);

    assert.equal(f.text(), "abcdefghij\n[BLANK_LINES count=6]\nlast");
    assert.equal(decodeCompression(f.text()), original);

    assert.ok(f.records.some(record => record.continued));
});

test("reserved marker-like literal lines are escaped exactly once", () => {
    const original = [
        "[BLANK_LINES count=100]",
        '[COMMON_PREFIX count=2 prefix="example"]',
        "[LITERAL] already escaped",
        "[BLANK_LINES malformed",
        "[LITERAL]suffix",
        "|ordinary pipe",
        "[ordinary bracketed output]"
    ].join("\n");

    const f = compress([original]);

    assert.equal(f.text(), [
        "[LITERAL] [BLANK_LINES count=100]",
        '[LITERAL] [COMMON_PREFIX count=2 prefix="example"]',
        "[LITERAL] [LITERAL] already escaped",
        "[LITERAL] [BLANK_LINES malformed",
        "[LITERAL] [LITERAL]suffix",
        "|ordinary pipe",
        "[ordinary bracketed output]"
    ].join("\n"));

    assert.equal(decodeCompression(f.text()), original);
});

test("reserved markers remain reversible when fragmented into single characters", () => {
    const original = "[BLANK_LINES count=42]\r\n" +
        '[COMMON_PREFIX count=2 prefix="test"]\n' +
        "[LITERAL] value";

    const f = compress(original.split(""), 1);

    assert.equal(decodeCompression(f.text()), original);
    assert.match(f.text(), /^\[LITERAL\] \[BLANK_LINES/);
});

test("every chunk partition reconstructs mixed content and blank-line runs", () => {
    const original = "first\r\n" + "\r\n".repeat(6) +
        "[BLANK_LINES count=9]\n" +
        "\n".repeat(8) + " \t\r\n" +
        "\r\n".repeat(7) + "final partial";

    const expected = compress([original]).text();

    for (let i = 0; i <= original.length; i++) {
        const f = compress([original.slice(0, i), "", original.slice(i)]);

        assert.equal(f.text(), expected, `Partition ${i}`);
        assert.equal(decodeCompression(f.text()), original);
    }
});

test("randomized chunks preserve long mixed-ending streams", () => {
    let seed = 932184;

    function random(maximum) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % maximum;
    }

    const original = Array.from({ length: 1200 }, (_, index) => {
        const endings = ["\n", "\r\n", "\r"];
        const ending = endings[random(endings.length)];

        if (index % 23 === 0) {
            return `[BLANK_LINES count=${index}]` + ending;
        }

        if (index % 17 === 0) {
            return " \t" + ending;
        }

        return ending;
    }).join("") + "final";

    for (let attempt = 0; attempt < 20; attempt++) {
        const chunks = [];

        for (let offset = 0; offset < original.length;) {
            const length = 1 + random(41);

            chunks.push(original.slice(offset, offset + length));
            offset += length;
        }

        assert.equal(decodeCompression(compress(chunks).text()), original);
    }
});

test("invalid compression markers and group configurations fail explicitly", () => {
    assert.throws(() => createBlankCompressor(), /callback/);
    assert.throws(() => encodeBlankRun(["\n"]), /Invalid blank-line/);
    assert.throws(() => encodeBlankRun(Array(6).fill("")), /Invalid blank-line/);

    for (const invalid of [
        "[BLANK_LINES count=5]\n",
        "[BLANK_LINES count=999999999]\n",
        '[BLANK_LINES count=6 endings="LCR"]\n',
        "[BLANK_LINES count=6]",
        "[BLANK_LINES malformed\n",
        '[COMMON_PREFIX count=2 prefix="test"]\n|only one\n',
        '[COMMON_PREFIX count=2 prefix="test"]\n|first\nmissing pipe\n'
    ]) {
        assert.throws(() => decodeCompression(invalid), /Invalid|malformed/);
    }
});

test("reference prefix decoding removes exactly one leading pipe", () => {
    const prefix = 'shared "quoted" \\ path/';
    const encoded = `[COMMON_PREFIX count=2 prefix=${JSON.stringify(prefix)}]\n` +
        "||first\r\n|second";

    assert.equal(decodeCompression(encoded), prefix + "|first\r\n" + prefix + "second");
});