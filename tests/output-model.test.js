const test = require("node:test");
const assert = require("node:assert/strict");

const Prism = require("prismjs");

const {
    getFrameSpans, appendSpans, appendMetadata,
    resetMetadata, restoreMetadata,
    normalizeProjection, projectOutput, projectDisplayOutput,
    mapSourceOffset, mapDisplayOffset,
    MAX_CHARS, MAX_SPANS
} = require("../ui/output-model");

const { flattenTokens } = require("../ui/highlight-projection");

function fixture() {
    return {
        rawOutput: "", processedOutput: "",
        rawOutputSpans: [], processedOutputSpans: []
    };
}

function append(target, text, processedText = text, metadata = {}) {
    appendMetadata(target, text, processedText, metadata);

    target.rawOutput += text;
    target.processedOutput += processedText;
}

function span(start, end, kind = "structural", language = undefined) {
    return { start, end, kind, ...(language ? { language } : {}) };
}

function types(value) {
    if (typeof value === "string") return [];
    if (Array.isArray(value)) return value.flatMap(types);

    return [value.type, ...types(value.content)];
}

test("Direct structural frames classify both output representations", () => {
    assert.deepEqual(getFrameSpans("Header\n", "Header\n", {
        kind: "structural"
    }), {
        raw: [span(0, 7)],
        processed: [span(0, 7)]
    });
});

test("Raw-only and processed-only frames retain independent coordinates", () => {
    const model = fixture();

    append(model, "Header\r\n", "", { kind: "structural" });
    append(model, "Ordinary\n", "");

    append(model, "", "Header\r\nOrdinary\n", {
        processedSpans: [span(0, 8)]
    });

    append(model, "", "…", {
        processedSpans: [span(0, 1, "truncation")]
    });

    assert.equal(model.rawOutput, "Header\r\nOrdinary\n");
    assert.equal(model.processedOutput, "Header\r\nOrdinary\n…");

    assert.deepEqual(model.rawOutputSpans, [span(0, 8)]);

    assert.deepEqual(model.processedOutputSpans, [
        span(0, 8),
        span("Header\r\nOrdinary\n".length, model.processedOutput.length, "truncation")
    ]);
});

test("Adjacent frames of the same language merge without splitting multiline code", () => {
    const model = fixture();

    append(model, "/* First\r", "\/* First\r", {
        outputLanguage: "file:js"
    });

    append(model, "\nSecond */", "\nSecond */", {
        outputLanguage: "file:js"
    });

    assert.deepEqual(model.rawOutputSpans, [
        span(0, model.rawOutput.length, "code", "file:js")
    ]);

    const projection = projectOutput(model.rawOutput, model.rawOutputSpans, Prism);

    assert.ok(projection);
    assert.equal(projection.text, "/* First\nSecond */");
    assert.ok(types(projection.tokens).includes("comment"));
});

test("Different language hints do not merge", () => {
    const model = fixture();

    append(model, "const x = 1;\n", "const x = 1;\n", {
        outputLanguage: "file:js"
    });

    append(model, "int y = 2;", "int y = 2;", {
        outputLanguage: "file:cs"
    });

    assert.equal(model.rawOutputSpans.length, 2);
    assert.equal(model.rawOutputSpans[0].language, "file:js");
    assert.equal(model.rawOutputSpans[1].language, "file:cs");
});

test("Explicit processed spans override the frame-wide classification", () => {
    const model = fixture();

    append(model, "Header\n", "Header\n", {
        kind: "structural",
        processedSpans: []
    });

    assert.deepEqual(model.rawOutputSpans, [span(0, 7)]);
    assert.deepEqual(model.processedOutputSpans, []);
});

test("Metadata overflow affects only the corresponding output representation", () => {
    const model = fixture();

    append(model, "Original", "Transformed", {
        processedSpans: null
    });

    assert.deepEqual(model.rawOutputSpans, []);
    assert.equal(model.processedOutputSpans, null);

    append(model, "Header", "Header", { kind: "structural" });

    assert.equal(model.rawOutput, "OriginalHeader");
    assert.equal(model.processedOutput, "TransformedHeader");
    assert.deepEqual(model.rawOutputSpans, [span(8, 14)]);
    assert.equal(model.processedOutputSpans, null);
});

test("Invalid frame spans fail safely without changing either output string", () => {
    const model = fixture();

    append(model, "Original", "Processed", {
        processedSpans: [span(0, 500)]
    });

    assert.equal(model.rawOutput, "Original");
    assert.equal(model.processedOutput, "Processed");
    assert.equal(model.processedOutputSpans, null);
});

test("Large output disables decoration without imposing a text limit", () => {
    const model = fixture();
    const text = "x".repeat(MAX_CHARS + 1);

    append(model, text, "Small output");

    assert.equal(model.rawOutput.length, MAX_CHARS + 1);
    assert.equal(model.rawOutputSpans, null);
    assert.deepEqual(model.processedOutputSpans, []);
});

test("Accumulated metadata remains bounded", () => {
    const existing = [];

    for (let index = 0; index < MAX_SPANS; index++) {
        const result = appendSpans(existing, index * 2, "ab", [
            span(0, 1)
        ]);

        assert.equal(result, existing);
    }

    assert.equal(existing.length, MAX_SPANS);

    assert.equal(appendSpans(existing, MAX_SPANS * 2, "ab", [
        span(0, 1)
    ]), null);
});

test("Reset replaces old metadata when a run is cleared or replaced", () => {
    const model = fixture();

    append(model, "Old header", "Old header", { kind: "structural" });

    model.rawOutput = "New error";
    model.processedOutput = "New error";

    resetMetadata(model, { kind: "error" });

    assert.deepEqual(model.rawOutputSpans, [span(0, 9, "error")]);
    assert.deepEqual(model.processedOutputSpans, [span(0, 9, "error")]);

    model.rawOutput = "";
    model.processedOutput = "";

    resetMetadata(model);

    assert.deepEqual(model.rawOutputSpans, []);
    assert.deepEqual(model.processedOutputSpans, []);
});

test("History restoration copies metadata instead of sharing mutable span objects", () => {
    const original = fixture();
    const restored = fixture();

    append(original, "Header", "Header", { kind: "structural" });

    restored.rawOutput = original.rawOutput;
    restored.processedOutput = original.processedOutput;

    restoreMetadata(restored, original);

    append(restored, " continues", " continues", { kind: "structural" });

    assert.deepEqual(original.rawOutputSpans, [span(0, 6)]);
    assert.deepEqual(restored.rawOutputSpans, [span(0, 16)]);
});

test("History restoration preserves disabled metadata and rejects stale ranges", () => {
    const model = fixture();

    model.rawOutput = "abc";
    model.processedOutput = "def";

    restoreMetadata(model, {
        rawOutputSpans: null,
        processedOutputSpans: [span(0, 9)]
    });

    assert.equal(model.rawOutputSpans, null);
    assert.equal(model.processedOutputSpans, null);
});

test("Physical line endings and Unicode offsets map exactly to textarea coordinates", () => {
    const source = "First\r\n😀ordinary\rWarning\n";
    const start = source.indexOf("Warning");

    const result = normalizeProjection(source, [
        span(start, source.length, "warning")
    ]);

    assert.equal(result.text, "First\n😀ordinary\nWarning\n");

    assert.equal(result.text.slice(
        result.spans[0].start, result.spans[0].end
    ), "Warning\n");

    assert.equal(source, "First\r\n😀ordinary\rWarning\n");
});

test("Ranges covering only the LF half of CRLF do not produce invalid empty spans", () => {
    const result = normalizeProjection("a\r\nb", [
        span(1, 2, "structural"),
        span(2, 3, "warning"),
        span(3, 4, "success")
    ]);

    assert.deepEqual(result, {
        text: "a\nb",
        spans: [
            span(1, 2, "structural"),
            span(2, 3, "success")
        ]
    });
});

test("ANSI sequences split across IPC frames receive correct final styling", () => {
    const model = fixture();

    append(model, "\x1b[3");
    append(model, "2mGreen\r");
    append(model, "\nStill green");
    append(model, "\x1b[0mNormal");

    const projection = projectOutput(model.rawOutput, model.rawOutputSpans, Prism);

    assert.ok(projection);

    assert.equal(flattenTokens(projection.tokens),
        "\x1b[32mGreen\nStill green\x1b[0mNormal");

    assert.ok(types(projection.tokens).includes("ansi-fg-32"));

    assert.equal(model.rawOutput,
        "\x1b[32mGreen\r\nStill green\x1b[0mNormal");
});

test("Display projection hides ANSI styling sequences while preserving original text", () => {
    const source = "Before\r\n\x1b[31mRed\x1b[0m\r\n\x1b[32mGreen\x1b[39m";

    const original = projectOutput(source, [], Prism);
    const display = projectDisplayOutput(source, [], Prism);

    assert.ok(original);
    assert.ok(display);

    assert.equal(original.text,
        "Before\n\x1b[31mRed\x1b[0m\n\x1b[32mGreen\x1b[39m");

    assert.equal(display.text, "Before\nRed\nGreen");
    assert.equal(flattenTokens(display.tokens), display.text);

    assert.ok(types(display.tokens).includes("ansi-fg-31"));
    assert.ok(types(display.tokens).includes("ansi-fg-32"));
    assert.ok(!types(display.tokens).includes("ansi-control"));

    assert.equal(source,
        "Before\r\n\x1b[31mRed\x1b[0m\r\n\x1b[32mGreen\x1b[39m");
});

test("Display offsets map precisely across hidden foreground and reset sequences", () => {
    const source = "\x1b[31mRed\x1b[0m!";
    const display = projectDisplayOutput(source, [], Prism);

    assert.equal(display.text, "Red!");

    assert.deepEqual(display.hiddenRanges, [
        { start: 0, end: 5 },
        { start: 8, end: 12 }
    ]);

    assert.equal(mapSourceOffset(0, display.hiddenRanges), 0);
    assert.equal(mapSourceOffset(2, display.hiddenRanges), 0);
    assert.equal(mapSourceOffset(7, display.hiddenRanges), 2);
    assert.equal(mapSourceOffset(10, display.hiddenRanges), 3);
    assert.equal(mapSourceOffset(13, display.hiddenRanges), 4);

    assert.equal(mapDisplayOffset(0, display.hiddenRanges, false), 0);
    assert.equal(mapDisplayOffset(0, display.hiddenRanges, true), 5);
    assert.equal(mapDisplayOffset(3, display.hiddenRanges, false), 8);
    assert.equal(mapDisplayOffset(3, display.hiddenRanges, true), 12);
    assert.equal(mapDisplayOffset(4, display.hiddenRanges, true), 13);

    const start = mapDisplayOffset(0, display.hiddenRanges, true);
    const end = mapDisplayOffset(3, display.hiddenRanges, false);

    assert.equal(source.slice(start, end), "Red");
});

test("Adjacent styling sequences share a single hidden coordinate range", () => {
    const source = "\x1b[31m\x1b[32mGreen";
    const display = projectDisplayOutput(source, [], Prism);

    assert.equal(display.text, "Green");
    assert.deepEqual(display.hiddenRanges, [{ start: 0, end: 10 }]);
    assert.equal(mapDisplayOffset(0, display.hiddenRanges, true), 10);

    assert.ok(types(display.tokens).includes("ansi-fg-32"));
});

test("Completing a split ANSI sequence preserves selection in preceding output", () => {
    const partial = "Earlier text\n\x1b[3";
    const completed = partial + "2mGreen\x1b[0m";

    const previous = projectDisplayOutput(partial, [], Prism);
    const next = projectDisplayOutput(completed, [], Prism);

    assert.equal(previous.text, partial);
    assert.equal(next.text, "Earlier text\nGreen");

    const start = mapDisplayOffset(0, previous.hiddenRanges, true);
    const end = mapDisplayOffset(7, previous.hiddenRanges, false);

    assert.equal(mapSourceOffset(start, next.hiddenRanges), 0);
    assert.equal(mapSourceOffset(end, next.hiddenRanges), 7);

    assert.equal(next.text.slice(
        mapSourceOffset(start, next.hiddenRanges),
        mapSourceOffset(end, next.hiddenRanges)
    ), "Earlier");
});

test("Other terminal controls and literal bracket sequences remain visible", () => {
    const source = "Literal [31m\n"
        + "\x1b[2J"
        + "\x1b]8;;https://example.com/\x07"
        + "Example"
        + "\x1b]8;;\x07"
        + "\x1b[31";

    const display = projectDisplayOutput(source, [], Prism);

    assert.equal(display.text, source);
    assert.deepEqual(display.hiddenRanges, []);
});

test("Display projection supports exact physical source preservation and bounded fallback", () => {
    const source = "😀\r\n\x1b[94mBlue\x1b[0m";

    const display = projectDisplayOutput(source, [], Prism);

    assert.equal(display.text, "😀\nBlue");

    assert.equal(mapDisplayOffset(3, display.hiddenRanges, true), 8);

    assert.equal(source, "😀\r\n\x1b[94mBlue\x1b[0m");

    assert.equal(projectDisplayOutput(source, null, Prism), null);

    assert.equal(projectDisplayOutput(
        "x".repeat(MAX_CHARS + 1), [], Prism
    ), null);
});

test("Disabled or oversized output projections fall back without altering source", () => {
    assert.equal(projectOutput("Original text", null, Prism), null);
    assert.equal(projectOutput("x".repeat(MAX_CHARS + 1), [], Prism), null);
    assert.equal(projectOutput("x".repeat(10001), [], Prism), null);
});