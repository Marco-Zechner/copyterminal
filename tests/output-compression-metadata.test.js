const test = require("node:test");
const assert = require("node:assert/strict");

const { createOutputProcessor } = require("../agent/modules/text/output-processor");

function run(source, settings = {}, chunks = null) {
    const frames = [];

    const processor = createOutputProcessor({
        onOutput: (text, metadata) => frames.push({ text, ...metadata })
    });

    processor.beginSection(settings);

    for (const chunk of chunks ?? [source]) {
        processor.write(chunk);
    }

    const stats = processor.endSection();

    const raw = frames.map(frame => frame.text).join("");
    const processed = frames.map(frame => frame.processedText ?? "").join("");
    const decorations = [];

    let offset = 0;

    for (const frame of frames) {
        const text = frame.processedText ?? "";

        let previousEnd = 0;

        for (const span of frame.processedSpans ?? []) {
            assert.ok(Number.isSafeInteger(span.start));
            assert.ok(Number.isSafeInteger(span.end));
            assert.ok(span.start >= previousEnd);
            assert.ok(span.end > span.start);
            assert.ok(span.end <= text.length);

            decorations.push({
                kind: span.kind,
                text: text.slice(span.start, span.end),
                start: offset + span.start,
                end: offset + span.end
            });

            previousEnd = span.end;
        }

        offset += text.length;
    }

    assert.equal(raw, source);

    for (const item of decorations) {
        assert.equal(processed.slice(item.start, item.end), item.text);
    }

    return { raw, processed, decorations, stats };
}

function texts(result, kind) {
    return result.decorations.filter(item => item.kind === kind)
        .map(item => item.text);
}

test("Generated blank-line compression has authoritative provenance", () => {
    const source = "Before\r\n" + "\r\n".repeat(8) + "After\r\n";
    const result = run(source, { combineLines: true });

    assert.equal(result.processed, "Before\r\n[BLANK_LINES count=8]\r\nAfter\r\n");

    assert.deepEqual(texts(result, "compression"), [
        "[BLANK_LINES count=8]\r\n"
    ]);

    assert.deepEqual(texts(result, "truncation"), []);
});

test("Common-prefix headers and suffix delimiters are identified separately from content", () => {
    const prefix = "A sufficiently long common prefix for compression: ";
    const source = Array.from({ length: 10 }, (_, index) =>
        prefix + index + "\r\n").join("");

    const result = run(source, { combineLines: true });
    const decorations = texts(result, "compression");

    assert.match(result.processed, /^\[COMMON_PREFIX count=10 /);
    assert.ok(decorations[0].startsWith("[COMMON_PREFIX"));
    assert.ok(decorations[0].endsWith("\n|"));

    assert.equal(decorations.slice(1).length, 9);
    assert.ok(decorations.slice(1).every(text => text === "|"));
});

test("Literal reserved markers are not mistaken for generated compression", () => {
    const source = [
        "[BLANK_LINES count=8]",
        "[COMMON_PREFIX count=4 prefix=example]",
        "[LITERAL] Ordinary text",
        "[TRUNCATED: 42 chars omitted from end]",
        "…"
    ].join("\n");

    const result = run(source, { combineLines: false });

    assert.equal(result.processed, source);
    assert.deepEqual(result.decorations, []);
});

test("Only the generated literal escape prefix receives compression metadata", () => {
    const source = "[BLANK_LINES count=8]\n";
    const result = run(source, { combineLines: true });

    assert.equal(result.processed, "[LITERAL] " + source);
    assert.deepEqual(texts(result, "compression"), ["[LITERAL] "]);
});

test("End truncation identifies the generated annotation rather than retained text", () => {
    const source = "x".repeat(150) + "\r\n";
    const result = run(source, { maxLineLength: 65 });

    const first = result.decorations[0];

    assert.equal(first.kind, "truncation");
    assert.match(first.text, /^\[TRUNCATED: \d+ chars omitted from end\]$/);
    assert.ok(first.start > 0);
    assert.equal(result.processed[first.end], "\r");

    assert.ok(texts(result, "truncation").join("").includes("[SECTION OUTPUT SUMMARY]"));
});

test("Start truncation identifies the annotation before retained text", () => {
    const source = "x".repeat(150) + "\n";
    const result = run(source, {
        maxLineLength: 65,
        truncateDirection: "start"
    });

    const first = result.decorations[0];

    assert.equal(first.start, 0);
    assert.match(first.text, /^\[TRUNCATED: \d+ chars omitted from start\]$/);
    assert.equal(result.processed[first.end], " ");
});

test("Compact truncation marks only the generated ellipsis", () => {
    const source = "abc…defghijklmnopqrstuvwxyz\n";
    const result = run(source, { maxLineLength: 8 });

    assert.ok(result.processed.startsWith("abc…def…\n"));

    const first = result.decorations[0];

    assert.equal(first.kind, "truncation");
    assert.equal(first.start, 7);
    assert.equal(first.end, 8);
    assert.equal(first.text, "…");
});

test("A section-budget indicator carries truncation provenance", () => {
    const result = run("Oversized content\n", {
        maxOutputChars: 1
    });

    assert.equal(result.processed, "…");
    assert.deepEqual(texts(result, "truncation"), ["…"]);
});

test("Output suppression never retains decoration ranges for discarded text", () => {
    const result = run("\n".repeat(12) + "Oversized text\n", {
        combineLines: true,
        maxOutputChars: 0
    });

    assert.equal(result.processed, "");
    assert.deepEqual(result.decorations, []);
    assert.ok(result.stats.omittedChars > 0);
});

test("Mixed endings and arbitrary stream boundaries preserve marker coordinates", () => {
    const source = "Start 😀\r\n" + "\r\n".repeat(7) + "x".repeat(100) + "\r\nEnd";

    const settings = { combineLines: true, maxLineLength: 50 };

    const whole = run(source, settings);

    for (const chunkSize of [1, 2, 7, 31]) {
        const chunks = [];

        for (let offset = 0; offset < source.length; offset += chunkSize) {
            chunks.push(source.slice(offset, offset + chunkSize));
        }

        const fragmented = run(source, settings, chunks);

        assert.equal(fragmented.processed, whole.processed);

        for (const kind of ["compression", "truncation"]) {
            assert.equal(texts(fragmented, kind).join(""), texts(whole, kind).join(""));
        }
    }
});