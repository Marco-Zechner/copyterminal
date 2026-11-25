const test = require("node:test");
const assert = require("node:assert/strict");

const { createLineSplitter } = require("../agent/modules/text/line-splitter");
const { createBlankCompressor } = require("../agent/modules/text/blank-compressor");

const {
    PREFIX_LIMITS,
    commonPrefixLength,
    createPrefixGrouper,
    createPrefixCompressor
} = require("../agent/modules/text/prefix-compressor");

const { decodeCompression } = require("./helpers/decode-compression");

function record(text, ending = "\n") {
    return { kind: "content", text, ending, continued: false, final: true };
}

function groupLines(lines) {
    const groups = [];

    const grouper = createPrefixGrouper({
        onCandidate(candidate) {
            groups.push(candidate);
        }
    });

    for (const line of lines) {
        grouper.write(record(line));
    }

    grouper.flush();

    return groups;
}

function fixture(maxBufferedChars = 64 * 1024) {
    const groups = [];

    const prefix = createPrefixCompressor({
        onGroup(group) {
            groups.push(group);
        }
    });

    const blank = createBlankCompressor({
        onRecord: value => prefix.write(value)
    });

    const splitter = createLineSplitter({
        maxBufferedChars,
        onFragment: fragment => blank.write({ kind: "content", ...fragment })
    });

    function flush() {
        splitter.flush();
        blank.flush();
        prefix.flush();
    }

    function text() {
        return groups.flat().map(value => value.text + value.ending).join("");
    }

    return { groups, prefix, blank, splitter, flush, text };
}

function compress(chunks, maxBufferedChars) {
    const f = fixture(maxBufferedChars);

    for (const chunk of chunks) {
        f.splitter.write(chunk);

        assert.ok(f.prefix.getBufferedLines() < PREFIX_LIMITS.maxGroupLines);
        assert.ok(f.prefix.getBufferedChars() <=
            PREFIX_LIMITS.maxGroupLines * (PREFIX_LIMITS.maxLineChars + 2));
    }

    f.flush();

    assert.equal(f.prefix.getBufferedLines(), 0);
    assert.equal(f.blank.getBufferedLines(), 0);
    assert.equal(f.splitter.getBufferedChars(), 0);

    return f;
}

test("common prefix comparisons respect bounds and Unicode boundaries", () => {
    assert.equal(commonPrefixLength("abcdef", "abcxyz"), 3);
    assert.equal(commonPrefixLength("abcdef", "abcdef", 4), 4);
    assert.equal(commonPrefixLength("abc", "abcdef"), 3);
    assert.equal(commonPrefixLength("", "abcdef"), 0);

    assert.equal(commonPrefixLength("a\u{1F600}", "a\u{1F601}"), 1);
    assert.equal(commonPrefixLength("a\u{1F600}", "a\u{1F600}", 2), 1);
    assert.equal(commonPrefixLength("a\u{1F600}", "a\u{1F600}"), 3);
});

test("lookahead preserves strong groups and detaches a better pending pairing", () => {
    const lines = [
        "this/is/a/nice/path/to/my/file",
        "this/is/a/nice/path/to/file2",
        "this/is/a/nice/filepath",
        "this/is/a/nice/path/to/file3",
        "this/is/a/nice/path/to/file4"
    ];

    const groups = groupLines(lines);

    assert.deepEqual(groups.map(group => group.records.map(value => value.text)), [
        lines.slice(0, 2),
        lines.slice(2, 3),
        lines.slice(3, 5)
    ]);

    assert.deepEqual(groups.map(group => group.prefixLength), [
        "this/is/a/nice/path/to/".length,
        0,
        "this/is/a/nice/path/to/file".length
    ]);
});

test("detaching the pending line preserves the cached prefix of the previous group", () => {
    const lines = [
        "common/base/first-long-suffix",
        "common/base/second-long-suffix",
        "common/base/third-long-suffix-A",
        "common/base/third-long-suffix-B"
    ];

    const groups = groupLines(lines);

    assert.equal(groups.length, 2);
    assert.equal(groups[0].prefixLength, "common/base/".length);
    assert.equal(groups[1].prefixLength, "common/base/third-long-suffix-".length);

    assert.deepEqual(groups.flatMap(group => group.records.map(value => value.text)), lines);
});

test("short conceptual groups remain unchanged when their encoding would cost more", () => {
    const original = "public void Render() { }\npublic void Update() { }\n";

    const groups = groupLines([
        "public void Render() { }",
        "public void Update() { }"
    ]);

    assert.equal(groups.length, 1);
    assert.equal(groups[0].records.length, 2);

    const f = compress([original]);

    assert.equal(f.text(), original);
    assert.doesNotMatch(f.text(), /COMMON_PREFIX/);
});

test("long shared path prefixes compress with actual character savings", () => {
    const shared = "src/components/editor/";

    const names = [
        "Input.js", "Output.js", "History.js", "Toolbar.js",
        "Layout.js", "Search.js", "Tree.js", "Settings.js"
    ];

    const original = names.map(name => shared + name + "\n").join("");
    const f = compress([original]);

    assert.equal(f.text(),
        `[COMMON_PREFIX count=${names.length} prefix=${JSON.stringify(shared)}]\n` +
        names.map(name => "|" + name + "\n").join("")
    );

    assert.ok(original.length - f.text().length >= PREFIX_LIMITS.minSavings);
    assert.equal(decodeCompression(f.text()), original);
    assert.equal(f.groups.length, 1);
    assert.equal(f.groups[0].length, names.length + 1);
    assert.equal(f.groups[0][0].kind, "structural");
    assert.ok(f.groups[0].slice(1).every(value => value.kind === "content"));
});

test("identical repeated lines reconstruct even when the entire line is a prefix", () => {
    const line = "This is a long repeated diagnostic description.";
    const original = (line + "\n").repeat(10) + line;

    const f = compress([original]);

    assert.match(f.text(), /^\[COMMON_PREFIX count=11 prefix=/);
    assert.equal(f.groups[0][1].text, "|");
    assert.equal(f.groups[0].at(-1).ending, "");
    assert.equal(decodeCompression(f.text()), original);
});

test("JSON escaping preserves quotes, backslashes, tabs and control characters", () => {
    const shared = 'C:\\long directory\\quoted "value"\\\t\u0001/';
    const original = Array.from({ length: 10 }, (_, i) =>
        shared + String(i) + "\r\n"
    ).join("");

    const f = compress([original]);

    assert.match(f.text(), /\[COMMON_PREFIX count=10 prefix=/);
    assert.ok(f.text().includes(JSON.stringify(shared)));
    assert.equal(decodeCompression(f.text()), original);
});

test("suffixes starting with pipes preserve every original pipe", () => {
    const shared = "a/very/long/shared/path/to/an/output/file/";
    const suffixes = ["|alpha", "beta", "||gamma", "delta", "|epsilon"];

    const original = suffixes.map(value => shared + value + "\n").join("");
    const f = compress([original]);

    assert.equal(f.groups.length, 1);
    assert.equal(f.groups[0][1].text, "||alpha");
    assert.equal(f.groups[0][3].text, "|||gamma");
    assert.equal(decodeCompression(f.text()), original);
});

test("whitespace-only prefixes and whitespace-only lines are not prefix compressed", () => {
    const indentation = " ".repeat(80) + "\t";
    const original = ["a", "b", "c", "d"].map(value =>
        indentation + value + "\n"
    ).join("") + indentation.repeat(10) + "\n";

    const f = compress([original]);

    assert.equal(f.text(), original);
    assert.doesNotMatch(f.text(), /COMMON_PREFIX/);
});

test("blank-line markers interrupt groups without being escaped", () => {
    const shared = "long/shared/prefix/for/a/generated/path/";
    const first = Array.from({ length: 5 }, (_, i) => shared + i + "\n").join("");
    const second = Array.from({ length: 5 }, (_, i) => shared + (i + 5) + "\n").join("");

    const original = first + "\n".repeat(7) + second;
    const f = compress([original]);

    assert.equal(f.groups.length, 3);
    assert.match(f.groups[0][0].text, /^\[COMMON_PREFIX count=5 /);
    assert.equal(f.groups[1][0].text, "[BLANK_LINES count=7]");
    assert.match(f.groups[2][0].text, /^\[COMMON_PREFIX count=5 /);
    assert.equal(decodeCompression(f.text()), original);
});

test("literal reserved markers are safe both inside and outside compressed groups", () => {
    const shared = "[COMMON_PREFIX literal description that is not metadata: ";
    const original = "[BLANK_LINES count=8]\n" +
        Array.from({ length: 10 }, (_, i) => shared + i + "]\n").join("") +
        "[LITERAL] original text";

    const f = compress([original]);

    assert.match(f.text(), /^\[LITERAL\] \[BLANK_LINES count=8\]/);
    assert.match(f.text(), /\[COMMON_PREFIX count=10 prefix=/);
    assert.match(f.text(), /\[LITERAL\] \[LITERAL\] original text$/);
    assert.equal(decodeCompression(f.text()), original);
});

test("oversized candidate lines and fragmented lines bypass prefix compression", () => {
    const shared = "x".repeat(PREFIX_LIMITS.maxLineChars + 100);
    const original = shared + "A\n" + shared + "B\n";

    for (const bufferSize of [64 * 1024, 1024]) {
        const f = compress([original], bufferSize);

        assert.equal(f.text(), original);
        assert.doesNotMatch(f.text(), /COMMON_PREFIX/);
    }
});

test("maximum prefix length bounds metadata without losing suffix content", () => {
    const shared = "p".repeat(PREFIX_LIMITS.maxPrefixChars + 200);
    const original = Array.from({ length: 8 }, (_, i) =>
        shared + i + "\n"
    ).join("");

    const f = compress([original]);
    const expectedPrefix = shared.slice(0, PREFIX_LIMITS.maxPrefixChars);

    assert.equal(f.groups.length, 1);
    assert.equal(f.groups[0][0].text,
        `[COMMON_PREFIX count=8 prefix=${JSON.stringify(expectedPrefix)}]`
    );

    assert.equal(decodeCompression(f.text()), original);
});

test("large streams produce bounded, independently profitable compression groups", () => {
    const shared = "long/shared/path/".repeat(8);
    const total = 4096;

    const original = Array.from({ length: total }, (_, i) =>
        shared + String(i).padStart(5, "0") + "\n"
    ).join("");

    const f = fixture();

    for (let offset = 0; offset < original.length; offset += 8192) {
        f.splitter.write(original.slice(offset, offset + 8192));

        assert.ok(f.prefix.getBufferedLines() < PREFIX_LIMITS.maxGroupLines);
        assert.ok(f.prefix.getBufferedChars() <=
            PREFIX_LIMITS.maxGroupLines * (PREFIX_LIMITS.maxLineChars + 2));
    }

    f.flush();

    assert.ok(f.groups.length > 1);

    for (const group of f.groups) {
        assert.ok(group.length <= PREFIX_LIMITS.maxGroupLines + 1);

        const encoded = group.map(value => value.text + value.ending).join("");

        if (group[0].kind === "structural") {
            assert.ok(decodeCompression(encoded).length - encoded.length >= PREFIX_LIMITS.minSavings);
        }
    }

    assert.equal(decodeCompression(f.text()), original);
    assert.ok(f.text().length < original.length / 2);
});

test("prefix groups cannot cross a tool flush boundary", () => {
    const shared = "long/shared/path/to/a/project/directory/";
    const first = shared + "first\n";
    const second = shared + "second\n";

    const f = fixture();

    f.splitter.write(first);
    f.flush();

    f.splitter.write(second);
    f.flush();

    f.flush();

    assert.equal(f.text(), first + second);
    assert.equal(f.groups.length, 2);
    assert.doesNotMatch(f.text(), /COMMON_PREFIX/);
});

test("every chunk partition preserves the same compression decisions", () => {
    const shared = "common/long/prefix/for/the/output/";
    const original = shared + "first\r\n" +
        shared + "second\n" +
        shared + "third\r" +
        shared + "|fourth\n" +
        "\n".repeat(7) +
        "[LITERAL] original\r\n" +
        shared + "a\r\n" +
        shared + "b\r\n" +
        shared + "c";

    const expected = compress([original]).text();

    for (let i = 0; i <= original.length; i++) {
        const f = compress([original.slice(0, i), "", original.slice(i)]);

        assert.equal(f.text(), expected, `Partition ${i}`);
        assert.equal(decodeCompression(f.text()), original);
    }
});

test("randomized mixed content remains reversible across arbitrary chunk boundaries", () => {
    let seed = 128675;

    function random(maximum) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % maximum;
    }

    const prefixes = [
        "src/components/shared/long/generated/",
        "src/components/shared/long/private/",
        "src/components/shared/other/",
        '[COMMON_PREFIX literal "quoted" description] ',
        "\t" + " ".repeat(30),
        "different-content/"
    ];

    const endings = ["\n", "\r\n", "\r"];
    const parts = [];

    for (let group = 0; group < 100; group++) {
        const shared = prefixes[random(prefixes.length)];
        const count = 2 + random(15);

        for (let i = 0; i < count; i++) {
            parts.push(shared + (i % 3 === 0 ? "|" : "") +
                String(random(10000)) + endings[random(endings.length)]);
        }

        if (group % 3 === 0) {
            parts.push("\n".repeat(6 + random(10)));
        }
    }

    const original = parts.join("") + "[LITERAL] final partial";
    const expected = compress([original]).text();

    for (let attempt = 0; attempt < 20; attempt++) {
        const chunks = [];

        for (let offset = 0; offset < original.length;) {
            const size = 1 + random(251);

            chunks.push(original.slice(offset, offset + size));
            offset += size;
        }

        const f = compress(chunks);

        assert.equal(f.text(), expected);
        assert.equal(decodeCompression(f.text()), original);
    }
});

test("prefix compressors require explicit output callbacks", () => {
    assert.throws(() => createPrefixGrouper(), /callback/);
    assert.throws(() => createPrefixCompressor(), /callback/);
});