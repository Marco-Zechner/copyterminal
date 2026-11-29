const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createGroupEmitter,
    createOutputProcessor,
    MAX_BATCH_SPANS
} = require("../agent/modules/text/output-processor");

function record(text, kind = "content", ending = "") {
    return { text, kind, ending, continued: false, final: true };
}

function fixture(maxBatchChars = 65536) {
    const frames = [];

    const emitter = createGroupEmitter({
        maxBatchChars,
        onText: (text, spans) => frames.push({ text, spans })
    });

    return { emitter, frames };
}

function processorFixture(options = {}) {
    const frames = [];

    const processor = createOutputProcessor({
        ...options,
        onOutput: (text, metadata) => frames.push({ text, ...metadata })
    });

    return { processor, frames };
}

function span(start, end) {
    return { start, end, kind: "structural" };
}

function structuralText(frame) {
    if (Array.isArray(frame.processedSpans)) {
        return frame.processedSpans.map(item =>
            frame.processedText.slice(item.start, item.end)).join("");
    }

    return frame.kind === "structural" ? frame.processedText : "";
}

test("Ordinary output is emitted unchanged without decoration spans", () => {
    const { emitter, frames } = fixture();

    emitter.emitGroup([record("First", "content", "\r\n")]);
    emitter.emitGroup([record("Second 😀", "content", "\n")]);

    emitter.flush();

    assert.deepEqual(frames, [{
        text: "First\r\nSecond 😀\n",
        spans: []
    }]);
});

test("Structural ranges retain their exact offsets in mixed groups", () => {
    const { emitter, frames } = fixture();

    emitter.emitGroup([
        record("before", "content", "\r\n"),
        record("header 😀", "structural", "\n"),
        record("body", "content", "\r"),
        record("footer", "structural")
    ]);

    emitter.flush();

    const text = "before\r\nheader 😀\nbody\rfooter";
    const start = "before\r\n".length;

    assert.deepEqual(frames, [{
        text,
        spans: [
            span(start, start + "header 😀\n".length),
            span(text.indexOf("footer"), text.length)
        ]
    }]);
});

test("Adjacent structural records coalesce across group boundaries", () => {
    const { emitter, frames } = fixture();

    emitter.emitGroup([record("Header", "structural", "\n")]);
    emitter.emitGroup([record("Metadata", "structural", "\r\n")]);
    emitter.emitGroup([record("ordinary", "content", "\n")]);

    emitter.flush();

    assert.deepEqual(frames, [{
        text: "Header\nMetadata\r\nordinary\n",
        spans: [span(0, "Header\nMetadata\r\n".length)]
    }]);
});

test("Batch flushing resets decoration offsets for subsequent frames", () => {
    const { emitter, frames } = fixture(10);

    emitter.emitGroup([record("12345678")]);
    emitter.emitGroup([record("abc", "structural")]);
    emitter.emitGroup([record("de")]);

    emitter.flush();

    assert.deepEqual(frames, [
        { text: "12345678", spans: [] },
        { text: "abcde", spans: [span(0, 3)] }
    ]);
});

test("Oversized groups remain atomic and preserve local metadata", () => {
    const { emitter, frames } = fixture(5);

    emitter.emitGroup([record("abc")]);
    emitter.emitGroup([
        record("1234"),
        record("header", "structural"),
        record("5678")
    ]);
    emitter.emitGroup([record("end", "structural")]);

    emitter.flush();

    assert.deepEqual(frames, [
        { text: "abc", spans: [] },
        { text: "1234header5678", spans: [span(4, 10)] },
        { text: "end", spans: [span(0, 3)] }
    ]);
});

test("Empty records do not produce empty decoration spans", () => {
    const { emitter, frames } = fixture();

    emitter.emitGroup([
        record("", "structural"),
        record("ordinary"),
        record("", "structural"),
        record("", "structural", "\n")
    ]);

    emitter.flush();

    assert.deepEqual(frames, [{
        text: "ordinary\n",
        spans: [span(8, 9)]
    }]);
});

test("Metadata overflow never truncates text or publishes incomplete ranges", () => {
    const { emitter, frames } = fixture();

    const records = [];

    for (let index = 0; index <= MAX_BATCH_SPANS; index++) {
        records.push(record("x", "structural"), record("y"));
    }

    emitter.emitGroup(records);
    emitter.flush();

    assert.deepEqual(frames, [{
        text: "xy".repeat(MAX_BATCH_SPANS + 1),
        spans: null
    }]);

    emitter.emitGroup([record("next", "structural")]);
    emitter.flush();

    assert.deepEqual(frames[1], {
        text: "next",
        spans: [span(0, 4)]
    });
});

test("Raw and processed structural metadata remain available without output limits", () => {
    const { processor, frames } = processorFixture();

    processor.beginSection();
    processor.write("Header\r\n", { kind: "structural" });
    processor.write("Ordinary 😀\r");
    processor.write("\nNext line\n");
    processor.write("Footer\n", { kind: "structural" });
    processor.endSection();

    const expected = "Header\r\nOrdinary 😀\r\nNext line\nFooter\n";

    assert.equal(frames.map(frame => frame.text).join(""), expected);
    assert.equal(frames.map(frame => frame.processedText).join(""), expected);

    assert.equal(frames.map(structuralText).join(""), "Header\r\nFooter\n");
});

test("Budgeted structural records preserve metadata after passing through the emitter", () => {
    const { processor, frames } = processorFixture();

    processor.beginSection({
        maxOutputChars: 10000,
        maxLineLength: 100
    });

    processor.write("Tool header\r\n", { kind: "structural" });
    processor.write("First line\nSecond line\n");
    processor.write("Tool footer\n", { kind: "structural" });

    processor.endSection();

    const expected = "Tool header\r\nFirst line\nSecond line\nTool footer\n";

    assert.equal(frames.map(frame => frame.text).join(""), expected);
    assert.equal(frames.map(frame => frame.processedText).join(""), expected);

    assert.equal(frames.map(structuralText).join(""),
        "Tool header\r\nTool footer\n");

    assert.ok(frames.some(frame =>
        frame.processedSpans?.length > 0),
        "Structural metadata did not survive the section budget.");
});

test("Diagnostic JSON and execution events remain separate from display metadata", () => {
    const { processor, frames } = processorFixture();

    processor.write('{"message":"Example"}', { stream: "diagnostic" });
    processor.write("", { stream: "ui", event: "tool-start", toolId: "test" });

    processor.endSection();

    assert.equal(frames.length, 2);
    assert.equal(frames[0].stream, "diagnostic");
    assert.equal(frames[0].processedSpans, undefined);
    assert.equal(frames[1].event, "tool-start");
    assert.equal(frames[1].processedSpans, undefined);
});