const test = require("node:test");
const assert = require("node:assert/strict");

const { createOutputProcessor } = require("../agent/modules/text/output-processor");
const { LITERAL_ESCAPE, RESERVED_PREFIXES } = require("../agent/modules/text/compression-format");
const { decodeCompression } = require("./helpers/decode-compression");

function process(source, settings, maxBufferedChars = 64 * 1024, chunkSize = 17) {
    const frames = [];

    const output = createOutputProcessor({
        maxBufferedChars,
        onOutput(text, metadata) {
            frames.push({ text, ...metadata });
        }
    });

    output.beginSection({
        combineLines: true,
        ...settings
    });

    for (let offset = 0; offset < source.length; offset += chunkSize) {
        output.write(source.slice(offset, offset + chunkSize));
    }

    const stats = output.endSection();

    return {
        stats,
        raw: frames.map(frame => frame.text).join(""),
        processed: frames.map(frame => frame.processedText).join("")
    };
}

function firstLine(text) {
    return text.split(/\r\n|\r|\n/, 1)[0];
}

test("literal escapes remain intact when the encoded line fits", () => {
    const source = "[BLANK_LINES count=100]\r\n";

    const result = process(source, {
        maxLineLength: 100
    });

    assert.equal(result.raw, source);
    assert.equal(result.processed, LITERAL_ESCAPE + source);
    assert.equal(result.stats.truncatedLines, 0);
    assert.equal(result.stats.truncatedChars, 0);
    assert.equal(decodeCompression(result.processed), source);
});

test("literal line truncation counts original content, not escape metadata", () => {
    const original = "[LITERAL] " + "0123456789".repeat(20);

    for (const direction of ["start", "end"]) {
        const result = process(original + "\n", {
            maxLineLength: 80,
            truncateDirection: direction
        });

        const line = firstLine(result.processed);

        assert.equal(result.raw, original + "\n");
        assert.ok(line.startsWith(LITERAL_ESCAPE));
        assert.ok(line.length <= 80);

        const content = line.slice(LITERAL_ESCAPE.length);

        const marker = /\[TRUNCATED: (\d+) chars omitted from (start|end)\]/;
        const match = marker.exec(content);

        assert.ok(match);
        assert.equal(match[2], direction);

        const retained = direction === "end"
            ? content.slice(0, match.index).trimEnd()
            : content.slice(match.index + match[0].length).trimStart();

        assert.equal(retained, direction === "end"
            ? original.slice(0, retained.length)
            : original.slice(-retained.length));

        const omitted = original.length - retained.length;

        assert.equal(Number(match[1]), omitted);
        assert.equal(result.stats.truncatedChars, omitted);
        assert.equal(result.stats.truncatedLines, 1);
    }
});

test("tiny limits never emit partial escapes or ambiguous literal markers", () => {
    for (const prefix of RESERVED_PREFIXES) {
        const original = prefix + " example " + "z".repeat(100);

        for (let limit = 1; limit <= LITERAL_ESCAPE.length; limit++) {
            for (const direction of ["start", "end"]) {
                const result = process(original + "\n", {
                    maxLineLength: limit,
                    truncateDirection: direction
                });

                const line = firstLine(result.processed);

                assert.ok(line.length <= limit);
                assert.ok(line.includes("\u2026"));
                assert.ok(!RESERVED_PREFIXES.some(value => line.startsWith(value)));

                const retained = line.length - 1;

                assert.equal(result.stats.truncatedChars, original.length - retained);
                assert.equal(result.stats.truncatedLines, 1);
                assert.equal(result.stats.compactLines, 1);

                assert.equal(decodeCompression(line + "\n"), line + "\n");
            }
        }
    }
});

test("a literal marker requiring an escape may need truncation even if its original text fits", () => {
    const original = "[LITERAL]";

    const result = process(original, {
        maxLineLength: LITERAL_ESCAPE.length,
        truncateDirection: "end"
    });

    const line = firstLine(result.processed);

    assert.ok(line.length <= LITERAL_ESCAPE.length);
    assert.ok(line.endsWith("\u2026"));
    assert.ok(!line.startsWith("[LITERAL]"));
    assert.equal(result.stats.truncatedLines, 1);
    assert.equal(result.stats.truncatedChars, original.length - line.length + 1);
});

test("escaped oversized lines preserve accounting across fragments", () => {
    const original = "[COMMON_PREFIX literal content] " + "abcdefghij".repeat(10000);

    for (const direction of ["start", "end"]) {
        const settings = {
            maxLineLength: 20,
            truncateDirection: direction
        };

        const single = process(original + "\r\n", settings);
        const fragmented = process(original + "\r\n", settings, 2, 7);

        const line = firstLine(fragmented.processed);
        const retained = line.length - LITERAL_ESCAPE.length - 1;

        assert.ok(line.startsWith(LITERAL_ESCAPE));
        assert.ok(line.length <= 20);
        assert.equal(fragmented.raw, original + "\r\n");

        assert.equal(fragmented.stats.truncatedLines, 1);
        assert.equal(fragmented.stats.truncatedChars, original.length - retained);

        assert.equal(fragmented.processed, single.processed);
        assert.deepEqual(fragmented.stats, single.stats);
    }
});

test("compression suffixes containing marker-like text remain valid", () => {
    const shared = "shared/generated/source/path/to/application/file/";
    const source = [
        shared + "[LITERAL] " + "a".repeat(100),
        shared + "[BLANK_LINES count=8] " + "b".repeat(100),
        shared + "[COMMON_PREFIX description] " + "c".repeat(100)
    ].join("\n") + "\n";

    const result = process(source, {
        maxLineLength: 8,
        truncateDirection: "start"
    });

    const lines = result.processed.split(/\r\n|\r|\n/);

    assert.match(lines[0], /^\[COMMON_PREFIX count=3 /);
    assert.deepEqual(lines.slice(1, 4), [
        "|\u2026aaaaaa",
        "|\u2026bbbbbb",
        "|\u2026cccccc"
    ]);

    assert.equal(result.stats.truncatedLines, 3);
    assert.equal(result.stats.compactLines, 3);
});