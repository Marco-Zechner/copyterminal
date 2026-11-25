const test = require("node:test");
const assert = require("node:assert/strict");

const { createOutputProcessor, createGroupEmitter } = require("../agent/modules/text/output-processor");
const processor = require("../agent/modules/text/processor");
const { success, failure } = require("../agent/tools/tool-result");

function fixture(options = {}) {
    const frames = [];

    const output = createOutputProcessor({
        ...options,
        onOutput(text, metadata) {
            frames.push({ text, ...metadata });
        }
    });

    return { output, frames };
}

function humanFrames(frames) {
    return frames.filter(frame => !frame.event && frame.stream !== "diagnostic");
}

function raw(frames) {
    return humanFrames(frames).map(frame => frame.text).join("");
}

function processed(frames) {
    return humanFrames(frames).map(frame => frame.processedText).join("");
}

function record(text, ending = "", kind = "content") {
    return { text, ending, kind };
}

test("raw output is immediate while incomplete processed lines remain buffered", () => {
    const { output, frames } = fixture();

    output.write("Hello");

    assert.equal(raw(frames), "Hello");
    assert.equal(processed(frames), "");
    assert.equal(output.getBufferedChars(), 5);

    output.write(" world\r");
    output.write("\n");

    assert.equal(raw(frames), "Hello world\r\n");
    assert.equal(processed(frames), "Hello world\r\n");
    assert.equal(output.getBufferedChars(), 0);
});

test("untransformed raw and processed output reconstruct the same content", () => {
    const { output, frames } = fixture({ maxBufferedChars: 4, maxBatchChars: 8 });
    const source = "Hello\r\n\nworld\rMore\n\u{1F642} final";

    for (const chunk of source.split("")) {
        output.write(chunk);
    }

    output.flush();

    assert.equal(raw(frames), source);
    assert.equal(processed(frames), source);
    assert.equal(output.getBufferedChars(), 0);
});

test("diagnostics and events never enter either display stream", () => {
    const { output, frames } = fixture();

    output.write("first\r", { stream: "processed" });
    output.write('{"type":"error","message":"diagnostic"}\r\n', { stream: "diagnostic" });
    output.write("", { stream: "ui", event: "example-event" });
    output.write("\nsecond", { stream: "processed" });

    output.flush();

    assert.equal(raw(frames), "first\r\nsecond");
    assert.equal(processed(frames), raw(frames));

    const diagnostic = frames.find(frame => frame.stream === "diagnostic");
    const event = frames.find(frame => frame.event === "example-event");

    assert.equal(diagnostic.text, '{"type":"error","message":"diagnostic"}\r\n');
    assert.equal(diagnostic.processedText, undefined);
    assert.equal(event.processedText, undefined);
});

test("structural output flushes pending content and remains distinct", () => {
    const { output, frames } = fixture();

    output.write("partial");
    output.write("[Generated marker]\r\n", { stream: "ui", kind: "structural" });
    output.write("next");

    output.flush();

    const expected = "partial[Generated marker]\r\nnext";

    assert.equal(raw(frames), expected);
    assert.equal(processed(frames), expected);

    const marker = frames.find(frame => frame.kind === "structural");

    assert.equal(marker.text, "[Generated marker]\r\n");
    assert.equal(marker.processedText, marker.text);

    assert.ok(frames.findIndex(frame => frame.processedText === "partial") <
        frames.indexOf(marker));
});

test("tool-boundary flushing does not insert synthetic line endings", () => {
    const { output, frames } = fixture();

    output.write("first partial");
    output.flush();
    output.flush();

    assert.equal(processed(frames), "first partial");

    output.write("second\r");
    output.flush();

    assert.equal(processed(frames), "first partialsecond\r");

    output.write("\nthird");
    output.flush();

    assert.equal(raw(frames), "first partialsecond\r\nthird");
    assert.equal(processed(frames), raw(frames));
    assert.equal(output.getBufferedChars(), 0);
});

test("oversized lines remain lossless with bounded buffering", () => {
    const { output, frames } = fixture({ maxBufferedChars: 4096, maxBatchChars: 8192 });
    const source = "x".repeat(1024 * 1024);

    output.write(source);

    assert.equal(raw(frames), source);
    assert.ok(output.getBufferedChars() <= 4097);

    output.flush();

    assert.equal(processed(frames), source);

    const batches = frames.filter(frame => frame.processedText);

    assert.ok(batches.every(frame => frame.processedText.length <= 8192));
    assert.equal(output.getBufferedChars(), 0);
});

test("output groups are batched without splitting atomic groups", () => {
    const emitted = [];

    const emitter = createGroupEmitter({
        maxBatchChars: 10,
        onText: text => emitted.push(text)
    });

    emitter.emitGroup([record("first", "\n")]);

    assert.equal(emitted.length, 0);
    assert.equal(emitter.getBufferedChars(), 6);

    const group = [
        record("[PREFIX]", "\n", "structural"),
        record("|a", "\n"),
        record("|b", "\n")
    ];

    emitter.emitGroup(group);

    assert.deepEqual(emitted, ["first\n", "[PREFIX]\n|a\n|b\n"]);

    emitter.emitGroup([record("end")]);
    emitter.flush();
    emitter.flush();

    assert.deepEqual(emitted, ["first\n", "[PREFIX]\n|a\n|b\n", "end"]);
    assert.equal(emitter.getBufferedChars(), 0);
});

test("empty writes and repeated flushes do not generate output", () => {
    const { output, frames } = fixture();

    output.write("");
    output.write("", { kind: "structural" });
    output.write("", { stream: "diagnostic" });
    output.flush();
    output.flush();

    assert.deepEqual(frames, []);
});

test("invalid output records and configuration fail explicitly", () => {
    assert.throws(() => createOutputProcessor(), /callback/);
    assert.throws(() => createGroupEmitter(), /callback/);
    assert.throws(() => createGroupEmitter({ onText() {}, maxBatchChars: 0 }), /positive/);

    const emitter = createGroupEmitter({ onText() {} });

    for (const group of [null, [], [{}], [record("x", "", "invalid")]]) {
        assert.throws(() => emitter.emitGroup(group), /group/i);
    }

    const { output } = fixture();

    assert.throws(() => output.write(null), /must be text/);
});

function execute(input, tools) {
    const frames = [];

    return new Promise(resolve => {
        const result = processor.run({
            input,
            tools,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            },
            onExit(exit) {
                resolve({ exit, frames });
            }
        });

        assert.equal(result.ok, true, result.error);
    });
}

test("Agent routes returned and streamed output through the same processor", async () => {
    const input = [
        { type: "section", args: { title: "First" } },
        { type: "returned" },
        { type: "streamed" },
        { type: "section", args: { title: "Second" } },
        { type: "returned" }
    ];

    const result = await execute(input, {
        returned: {
            run() {
                return success("returned partial");
            }
        },
        streamed: {
            run(value, context) {
                context.onOutput("streamed\r", { stream: "processed" });
                context.onOutput('{"type":"notice"}\r\n', { stream: "diagnostic" });
                context.onOutput("\nfinal", { stream: "processed" });

                return success();
            }
        }
    });

    assert.equal(result.exit.code, 0);
    assert.equal(raw(result.frames), processed(result.frames));
    assert.match(raw(result.frames), /returned partialstreamed\r\nfinalreturned partial/);
    assert.doesNotMatch(raw(result.frames), /"type":"notice"/);

    const starts = result.frames.filter(frame => frame.event === "tool-start");
    const endings = result.frames.filter(frame => frame.event === "tool-end");

    assert.equal(starts.length, 3);
    assert.equal(endings.length, 3);
    assert.ok(endings.every(frame => frame.status === "done"));

    const firstToolEnd = result.frames.findIndex(frame => frame.event === "tool-end");
    const firstProcessed = result.frames.findIndex(frame => frame.processedText === "returned partial");

    assert.ok(firstProcessed >= 0 && firstProcessed < firstToolEnd);

    const finalProcessed = result.frames.findIndex(frame => frame.processedText === "final");
    const secondToolEnd = result.frames.indexOf(endings[1]);

    assert.ok(finalProcessed >= 0 && finalProcessed < secondToolEnd);

    const prefix = result.frames.find(frame => frame.text.includes("RUN PREFIX"));
    const suffix = result.frames.find(frame => frame.text.includes("RUN SUFFIX"));

    assert.equal(prefix.kind, "structural");
    assert.equal(suffix.kind, "structural");
});

test("failed tools flush processed content before failure and skip events", async () => {
    const result = await execute([
        { type: "section", args: {} },
        { type: "failing" },
        { type: "unreachable" }
    ], {
        failing: {
            run(value, context) {
                context.onOutput("partial failure output", { stream: "processed" });

                return failure("Expected failure");
            }
        },
        unreachable: {
            run() {
                throw new Error("Unexpected execution");
            }
        }
    });

    assert.equal(result.exit.code, 1);
    assert.equal(raw(result.frames), processed(result.frames));

    const contentIndex = result.frames.findIndex(frame => frame.processedText === "partial failure output");
    const errorIndex = result.frames.findIndex(frame => frame.kind === "structural" && frame.text.includes("[Tool error]"));
    const failureIndex = result.frames.findIndex(frame => frame.event === "tool-end" && frame.status === "failed");
    const skippedIndex = result.frames.findIndex(frame => frame.event === "tool-end" && frame.status === "skipped");

    assert.ok(contentIndex >= 0);
    assert.ok(contentIndex < errorIndex);
    assert.ok(errorIndex < failureIndex);
    assert.ok(failureIndex < skippedIndex);
    assert.match(raw(result.frames), /Tool calls skipped: 1/);
});

test("Agent output statistics count raw content only once", async () => {
    const result = await execute([
        { type: "example" }
    ], {
        example: {
            run(value, context) {
                context.onOutput("abcd");
                context.onOutput('{"type":"notice"}\n', { stream: "diagnostic" });
                context.onOutput("ef\n");

                return success();
            }
        }
    });

    assert.equal(result.exit.code, 0);
    assert.equal(raw(result.frames), processed(result.frames));

    const suffix = result.frames.find(frame => frame.text.includes("RUN SUFFIX"));

    assert.match(suffix.text, /Run output: 7 characters/);
});