const test = require("node:test");
const assert = require("node:assert/strict");

const { createLineSplitter } = require("../agent/modules/text/line-splitter");
const { createPrefixCompressor } = require("../agent/modules/text/prefix-compressor");
const { createLineLimiter } = require("../agent/modules/text/line-limiter");

function record(text, ending = "\n", extra = {}) {
    return {
        kind: "content",
        text,
        ending,
        continued: false,
        final: true,
        ...extra
    };
}

function fixture(options = {}, maxBufferedChars = 64 * 1024) {
    const groups = [];

    const limiter = createLineLimiter({
        ...options,
        onGroup: group => groups.push(group)
    });

    const splitter = createLineSplitter({
        maxBufferedChars,
        onFragment: fragment => limiter.writeGroup([
            { kind: "content", ...fragment }
        ])
    });

    function flush() {
        splitter.flush();
        limiter.flush();
    }

    function text() {
        return groups.flat().map(value => value.text + value.ending).join("");
    }

    return { groups, limiter, splitter, flush, text };
}

function limitText(source, options, maxBufferedChars) {
    const f = fixture(options, maxBufferedChars);

    f.splitter.write(source);
    f.flush();

    assert.equal(f.limiter.getBufferedChars(), 0);

    return f;
}

test("unlimited output passes through without changes or truncation statistics", () => {
    const source = "first\r\n\n" + "x".repeat(100000) + "\rfinal";

    const f = limitText(source, {}, 4096);

    assert.equal(f.text(), source);
    assert.deepEqual(f.limiter.getStats(), {
        truncatedLines: 0, omittedChars: 0, compactLines: 0
    });
});

test("exact line boundaries preserve content, empty lines and original endings", () => {
    const source = "abcde\r\nabcd\n\nabcde\rxyz";
    const f = limitText(source, { maxLineLength: 5 }, 2);

    assert.equal(f.text(), source);
    assert.equal(f.limiter.getStats().truncatedLines, 0);
});

test("end truncation preserves the beginning and reports exact omitted characters", () => {
    const source = "0123456789".repeat(100);
    const limit = 80;

    const f = limitText(source, { maxLineLength: limit });
    const result = f.text();

    const match = /^(.*) \[TRUNCATED: (\d+) chars omitted from end\]$/.exec(result);

    assert.ok(match);
    assert.equal(result.length, limit);
    assert.equal(match[1], source.slice(0, match[1].length));
    assert.equal(Number(match[2]), source.length - match[1].length);

    assert.deepEqual(f.limiter.getStats(), {
        truncatedLines: 1,
        omittedChars: Number(match[2]),
        compactLines: 0
    });
});

test("start truncation preserves the end and reports exact omitted characters", () => {
    const source = "0123456789".repeat(100);
    const limit = 80;

    const f = limitText(source, {
        maxLineLength: limit,
        truncateDirection: "start"
    });

    const result = f.text();
    const match = /^\[TRUNCATED: (\d+) chars omitted from start\] (.*)$/.exec(result);

    assert.ok(match);
    assert.equal(result.length, limit);
    assert.equal(match[2], source.slice(-match[2].length));
    assert.equal(Number(match[1]), source.length - match[2].length);
    assert.equal(f.limiter.getStats().omittedChars, Number(match[1]));
});

test("tiny limits use compact markers while preserving exact aggregate counts", () => {
    for (const limit of [1, 2, 3, 8, 15]) {
        for (const direction of ["start", "end"]) {
            const source = "abcdefghijklmnopqrstuvwxyz";
            const f = limitText(source + "\r\n", {
                maxLineLength: limit,
                truncateDirection: direction
            });

            const keep = limit - 1;
            const retained = direction === "end"
                ? source.slice(0, keep)
                : keep ? source.slice(-keep) : "";

            const expected = direction === "end"
                ? retained + "\u2026"
                : "\u2026" + retained;

            assert.equal(f.text(), expected + "\r\n");
            assert.deepEqual(f.limiter.getStats(), {
                truncatedLines: 1,
                omittedChars: source.length - keep,
                compactLines: 1
            });
        }
    }
});

test("marker sizing retains the maximum possible content around digit boundaries", () => {
    for (const total of [39, 40, 41, 99, 100, 101, 999, 1000, 1001]) {
        for (const limit of [35, 36, 39, 40, 41, 42, 50, 80]) {
            if (total <= limit) continue;

            const source = "x".repeat(total);
            const f = limitText(source, { maxLineLength: limit });

            const omitted = f.limiter.getStats().omittedChars;
            const kept = total - omitted;

            assert.ok(f.text().length <= limit);

            const markerLength = n =>
                `[TRUNCATED: ${n} chars omitted from end]`.length;

            if (!f.limiter.getStats().compactLines) {
                assert.ok(kept + markerLength(omitted) +
                    Number(kept > 0) <= limit);

                assert.ok(kept + 1 + markerLength(omitted - 1) + 1 > limit);
            } else {
                assert.equal(kept, limit - 1);
            }
        }
    }
});

test("Unicode truncation does not split a retained surrogate pair", () => {
    const emoji = "\u{1F600}";

    const end = limitText(emoji + "abcdef", {
        maxLineLength: 2,
        truncateDirection: "end"
    }, 1);

    const start = limitText("abcdef" + emoji, {
        maxLineLength: 2,
        truncateDirection: "start"
    }, 1);

    assert.equal(end.text(), "\u2026");
    assert.equal(start.text(), "\u2026");
    assert.equal(end.limiter.getStats().omittedChars, 8);
    assert.equal(start.limiter.getStats().omittedChars, 8);

    const preserved = limitText(emoji + "abcdef", {
        maxLineLength: 3
    }, 1);

    assert.equal(preserved.text(), emoji + "\u2026");
    assert.equal(preserved.limiter.getStats().omittedChars, 6);
});

test("structural records are exempt from line-length limits", () => {
    const f = fixture({ maxLineLength: 3 });

    const structural = record("[BLANK_LINES count=200]", "\r\n", {
        kind: "structural"
    });

    f.limiter.writeGroup([structural]);
    f.flush();

    assert.equal(f.groups[0][0], structural);
    assert.equal(f.text(), structural.text + "\r\n");
    assert.equal(f.limiter.getStats().truncatedLines, 0);
});

test("compressed suffixes retain their leading pipe in either direction", () => {
    const shared = "a/long/shared/path/to/generated/output/";
    const suffixes = ["A".repeat(100), "B".repeat(100), "C".repeat(100)];

    for (const direction of ["start", "end"]) {
        const f = fixture({
            maxLineLength: 60,
            truncateDirection: direction
        });

        const prefix = createPrefixCompressor({
            onGroup: group => f.limiter.writeGroup(group)
        });

        for (const suffix of suffixes) {
            prefix.write(record(shared + suffix));
        }

        prefix.flush();
        f.flush();

        assert.equal(f.groups.length, 1);

        const group = f.groups[0];

        assert.equal(group.length, 4);
        assert.equal(group[0].kind, "structural");
        assert.match(group[0].text, /^\[COMMON_PREFIX count=3 /);

        let omitted = 0;

        for (const line of group.slice(1)) {
            assert.ok(line.prefixSuffix);
            assert.ok(line.text.startsWith("|"));
            assert.ok(line.text.length <= 60);

            const match = /\[TRUNCATED: (\d+) chars omitted/.exec(line.text);

            assert.ok(match);

            omitted += Number(match[1]);
        }

        assert.equal(f.limiter.getStats().truncatedLines, 3);
        assert.equal(f.limiter.getStats().omittedChars, omitted);
    }
});

test("a one-character compressed suffix reserves its pipe and records truncation", () => {
    const f = fixture({ maxLineLength: 1 });

    f.limiter.writeGroup([
        record('[COMMON_PREFIX count=2 prefix="shared/"]', "\n", {
            kind: "structural"
        }),
        record("|abc", "\n", { prefixSuffix: true }),
        record("||def", "\n", { prefixSuffix: true })
    ]);

    f.flush();

    assert.equal(f.groups.length, 1);
    assert.deepEqual(f.groups[0].slice(1).map(value => value.text), ["|", "|"]);

    assert.deepEqual(f.limiter.getStats(), {
        truncatedLines: 2,
        omittedChars: 7,
        compactLines: 2
    });
});

test("ordinary literal pipes do not receive compression suffix treatment", () => {
    const f = limitText("|abcdef", {
        maxLineLength: 3,
        truncateDirection: "start"
    });

    assert.equal(f.text(), "\u2026ef");
    assert.equal(f.limiter.getStats().omittedChars, 5);
});

test("oversized streamed lines retain only bounded selected content", () => {
    const source = "0123456789".repeat(200000);

    for (const direction of ["start", "end"]) {
        const f = fixture({
            maxLineLength: 100,
            truncateDirection: direction
        }, 4096);

        for (let offset = 0; offset < source.length; offset += 8192) {
            f.splitter.write(source.slice(offset, offset + 8192));

            assert.ok(f.limiter.getBufferedChars() <= 101);
            assert.ok(f.splitter.getBufferedChars() <= 4097);
            assert.equal(f.groups.length, 0);
        }

        f.splitter.write("\r");
        f.splitter.write("\n");
        f.flush();

        assert.equal(f.groups.length, 1);
        assert.equal(f.groups[0][0].ending, "\r\n");
        assert.equal(f.groups[0][0].text.length, 100);

        const match = /\[TRUNCATED: (\d+) chars omitted/.exec(f.text());

        assert.ok(match);
        assert.equal(f.limiter.getStats().truncatedLines, 1);
        assert.equal(f.limiter.getStats().omittedChars, Number(match[1]));
        assert.equal(f.limiter.getBufferedChars(), 0);
    }
});

test("all chunk partitions produce identical truncation and statistics", () => {
    const source = "first\r\n" + "a".repeat(120) + "\r\n" +
        "\n" + "b".repeat(90) + "\r" + "last";

    for (const direction of ["start", "end"]) {
        const options = { maxLineLength: 55, truncateDirection: direction };
        const expected = limitText(source, options, 7);

        for (let i = 0; i <= source.length; i++) {
            const f = fixture(options, 7);

            f.splitter.write(source.slice(0, i));
            f.splitter.write(source.slice(i));
            f.flush();

            assert.equal(f.text(), expected.text());
            assert.deepEqual(f.limiter.getStats(), expected.limiter.getStats());
        }
    }
});

test("tool boundary flushing resets fragments without resetting section totals", () => {
    const f = fixture({ maxLineLength: 3 }, 2);

    f.splitter.write("abcdef");
    f.flush();

    f.splitter.write("uvwxyz\r\n");
    f.flush();
    f.flush();

    assert.equal(f.text(), "ab\u2026uv\u2026\r\n");

    assert.deepEqual(f.limiter.getStats(), {
        truncatedLines: 2,
        omittedChars: 8,
        compactLines: 2
    });
});

test("invalid limiter configurations and unfinished fragments fail explicitly", () => {
    assert.throws(() => createLineLimiter(), /callback/);

    for (const value of [0, -1, Infinity, 1.5, "100"]) {
        assert.throws(() => createLineLimiter({
            onGroup() {},
            maxLineLength: value
        }), /maxLineLength/);
    }

    assert.throws(() => createLineLimiter({
        onGroup() {},
        truncateDirection: "middle"
    }), /direction/);

    const f = fixture({ maxLineLength: 5 }, 2);

    f.splitter.write("abcdef");

    assert.throws(() => f.limiter.flush(), /finish pending fragments/);

    f.flush();
});