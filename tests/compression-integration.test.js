const test = require("node:test");
const assert = require("node:assert/strict");

const { createOutputProcessor } = require("../agent/modules/text/output-processor");
const { PREFIX_LIMITS } = require("../agent/modules/text/prefix-compressor");
const { MAX_BLANK_GROUP_LINES } = require("../agent/modules/text/compression-format");
const { success, failure } = require("../agent/tools/tool-result");

const processor = require("../agent/modules/text/processor");
const { decodeCompression } = require("./helpers/decode-compression");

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

function sample() {
    const shared = "src/components/shared/generated/output/";

    return Array.from({ length: 12 }, (_, i) =>
        shared + String(i) + ".js\r\n"
    ).join("") + "\r\n".repeat(8) +
        "[BLANK_LINES count=7]\n" +
        "[LITERAL] original text\n" +
        "Final partial line";
}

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

function toolOutputs(frames) {
    const outputs = [];
    let active = null;

    for (const frame of frames) {
        if (frame.event === "tool-start") {
            assert.equal(active, null);

            active = { frames: [], id: frame.toolId };
        } else if (frame.event === "tool-end" && active?.id === frame.toolId) {
            outputs.push({
                id: active.id,
                status: frame.status,
                raw: raw(active.frames),
                processed: processed(active.frames)
            });

            active = null;
        } else if (active && !frame.event) {
            active.frames.push(frame);
        }
    }

    assert.equal(active, null);

    return outputs;
}

test("compression is disabled by default and preserves reserved literal lines", () => {
    const { output, frames } = fixture();
    const source = sample();

    output.write(source);
    output.flush();

    assert.equal(raw(frames), source);
    assert.equal(processed(frames), source);
    assert.equal(output.getBufferedChars(), 0);
});

test("combineLines enables blank and prefix compression in pipeline order", () => {
    const { output, frames } = fixture();
    const source = sample();

    output.beginSection({ combineLines: true });

    for (let offset = 0; offset < source.length; offset += 13) {
        output.write(source.slice(offset, offset + 13));
    }

    output.endSection();

    const encoded = processed(frames);

    assert.equal(raw(frames), source);
    assert.match(encoded, /\[COMMON_PREFIX count=12 prefix=/);
    assert.match(encoded, /\[BLANK_LINES count=8\]/);
    assert.match(encoded, /\[LITERAL\] \[BLANK_LINES count=7\]/);
    assert.ok(encoded.length < source.length);
    assert.equal(decodeCompression(encoded), source);
    assert.equal(output.getBufferedChars(), 0);
});

test("raw output remains immediate while compression candidates are pending", () => {
    const { output, frames } = fixture();

    output.beginSection({ combineLines: true });

    const first = "a/long/shared/path/to/generated/file-A\n";
    const second = "a/long/shared/path/to/generated/file-B\n";

    output.write(first);
    output.write(second);

    assert.equal(raw(frames), first + second);
    assert.equal(processed(frames), "");
    assert.ok(output.getBufferedChars() > 0);

    output.flush();

    assert.equal(decodeCompression(processed(frames)), first + second);
    assert.equal(output.getBufferedChars(), 0);
});

test("section changes flush pending candidates and reset compression defaults", () => {
    const { output, frames } = fixture();
    const source = sample();

    output.beginSection({ combineLines: true });
    output.write(source);

    output.beginSection({});

    const boundary = frames.length;

    output.write(source);
    output.endSection();

    assert.equal(decodeCompression(processed(frames.slice(0, boundary))), source);
    assert.equal(processed(frames.slice(boundary)), source);
    assert.equal(raw(frames), source + source);

    const outside = frames.length;

    output.write(source);
    output.flush();

    assert.equal(processed(frames.slice(outside)), source);
});

test("diagnostics and events do not interrupt or enter compression candidates", () => {
    const { output, frames } = fixture();

    output.beginSection({ combineLines: true });

    const shared = "long/shared/prefix/to/a/generated/file/";
    const lines = Array.from({ length: 8 }, (_, i) => shared + i + "\r\n");

    for (const line of lines) {
        output.write(line.slice(0, -1), { stream: "processed" });
        output.write('{"type":"notice"}\r\n', { stream: "diagnostic" });
        output.write("", { stream: "ui", event: "example" });
        output.write("\n", { stream: "processed" });
    }

    output.endSection();

    assert.equal(raw(frames), lines.join(""));
    assert.equal(decodeCompression(processed(frames)), lines.join(""));
    assert.match(processed(frames), /^\[COMMON_PREFIX count=8 prefix=/);
    assert.doesNotMatch(processed(frames), /"type":"notice"/);
    assert.equal(frames.filter(frame => frame.stream === "diagnostic").length, 8);
    assert.equal(frames.filter(frame => frame.event === "example").length, 8);
});

test("structural output flushes candidates and bypasses literal escaping", () => {
    const { output, frames } = fixture();

    output.beginSection({ combineLines: true });

    output.write("\n".repeat(6));

    const structural = "[LITERAL] generated structural output\n";

    output.write(structural, { kind: "structural", stream: "ui" });
    output.write("\n".repeat(6));

    output.endSection();

    const markerIndex = frames.findIndex(frame => frame.kind === "structural");

    assert.ok(markerIndex >= 0);
    assert.equal(frames[markerIndex].text, structural);
    assert.equal(frames[markerIndex].processedText, structural);

    assert.equal(processed(frames.slice(0, markerIndex)), "[BLANK_LINES count=6]\n");
    assert.equal(processed(frames.slice(markerIndex + 1)), "[BLANK_LINES count=6]\n");
});

test("compression groups remain atomic even with small output batches", () => {
    const { output, frames } = fixture({ maxBatchChars: 16 });

    output.beginSection({ combineLines: true });

    const shared = "a/long/shared/path/to/a/generated/output/";
    const source = Array.from({ length: 10 }, (_, i) => shared + i + "\n").join("");

    output.write(source);
    output.endSection();

    const emissions = frames.filter(frame => frame.processedText);

    assert.equal(emissions.length, 1);
    assert.match(emissions[0].processedText, /^\[COMMON_PREFIX count=10 prefix=/);
    assert.equal(decodeCompression(emissions[0].processedText), source);
});

test("large streams keep compression state bounded", () => {
    let rawChars = 0;
    let processedChars = 0;

    const output = createOutputProcessor({
        onOutput(text, metadata) {
            rawChars += text.length;
            processedChars += metadata.processedText?.length || 0;
        }
    });

    output.beginSection({ combineLines: true });

    const shared = "shared/directory/".repeat(12);
    const lines = 20000;

    const bound = 64 * 1024 + 1 +
        MAX_BLANK_GROUP_LINES * 2 +
        PREFIX_LIMITS.maxGroupLines * (PREFIX_LIMITS.maxLineChars + 2) +
        64 * 1024;

    for (let i = 0; i < lines; i++) {
        output.write(shared + String(i).padStart(8, "0") + "\n");

        if (i % 100 === 0) {
            output.write("\n".repeat(20));
        }

        assert.ok(output.getBufferedChars() <= bound);
    }

    output.endSection();

    assert.equal(output.getBufferedChars(), 0);
    assert.ok(rawChars > 1000000);
    assert.ok(processedChars < rawChars / 2);
});

test("Agent section settings affect returned and streamed tools equally", async () => {
    const source = sample();

    const result = await execute([
        { type: "returned" },
        { type: "section", args: { title: "Compressed", combineLines: "true" } },
        { type: "returned" },
        { type: "streamed" },
        { type: "section", args: { title: "Default settings" } },
        { type: "returned" },
        { type: "section", args: { combineLines: "false" } },
        { type: "streamed" }
    ], {
        returned: {
            run() {
                return success(source);
            }
        },
        streamed: {
            run(value, context) {
                for (let offset = 0; offset < source.length; offset += 7) {
                    context.onOutput(source.slice(offset, offset + 7), { stream: "processed" });
                }

                return success();
            }
        }
    });

    assert.equal(result.exit.code, 0);

    const tools = toolOutputs(result.frames);

    assert.equal(tools.length, 5);
    assert.ok(tools.every(tool => tool.raw === source && tool.status === "done"));

    assert.equal(tools[0].processed, source);
    assert.equal(decodeCompression(tools[1].processed), source);
    assert.equal(tools[1].processed, tools[2].processed);
    assert.ok(tools[1].processed.length < source.length);
    assert.equal(tools[3].processed, source);
    assert.equal(tools[4].processed, source);

    const suffix = result.frames.find(frame => frame.text.includes("RUN SUFFIX"));

    assert.ok(suffix);
    assert.equal(suffix.processedText, suffix.text);
    assert.ok(suffix.text.includes(`Run output: ${(source.length * 5).toLocaleString()} characters`));
});

test("Agent flushes compression between tools in the same section", async () => {
    const source = "long/shared/path/to/a/generated/output/file\n" + "\n".repeat(4);

    const result = await execute([
        { type: "section", args: { combineLines: "true" } },
        { type: "example" },
        { type: "example" }
    ], {
        example: {
            run() {
                return success(source);
            }
        }
    });

    assert.equal(result.exit.code, 0);

    const tools = toolOutputs(result.frames);

    assert.equal(tools.length, 2);

    for (const tool of tools) {
        assert.equal(tool.raw, source);
        assert.equal(tool.processed, source);
    }
});

test("failed tools flush compression before subsequent tools and recovery sections", async () => {
    const source = sample() + "\n";

    const result = await execute([
        { type: "section", args: { combineLines: "true", error: "skip-section" } },
        { type: "failing" },
        { type: "unreachable" },
        { type: "section", args: {} },
        { type: "recovery" }
    ], {
        failing: {
            run(value, context) {
                context.onOutput(source, { stream: "processed" });

                return failure("Expected diagnostic failure");
            }
        },
        unreachable: {
            run() {
                throw new Error("Unexpected tool execution");
            }
        },
        recovery: {
            run() {
                return success(source);
            }
        }
    });

    assert.equal(result.exit.code, 1);

    const tools = toolOutputs(result.frames);

    assert.equal(tools.length, 2);
    assert.equal(tools[0].status, "failed");
    assert.equal(tools[1].status, "done");

    assert.equal(decodeCompression(tools[0].processed),
        source + "[Tool error] Expected diagnostic failure\r\n");

    assert.equal(tools[1].processed, source);

    assert.ok(result.frames.some(frame =>
        frame.event === "tool-end" && frame.status === "skipped"));
});

test("interrupted tools flush accepted output before execution finishes", async () => {
    const source = sample();

    const result = await execute([
        { type: "section", args: { combineLines: "true" } },
        { type: "interrupt" },
        { type: "unreachable" }
    ], {
        interrupt: {
            run(value, context) {
                context.onOutput(source, { stream: "processed" });

                assert.equal(processor.stop().ok, true);

                return success();
            }
        },
        unreachable: {
            run() {
                throw new Error("Unexpected execution");
            }
        }
    });

    assert.equal(result.exit.signal, "stopped");

    const tools = toolOutputs(result.frames);

    assert.equal(tools.length, 1);
    assert.equal(tools[0].status, "interrupted");
    assert.equal(tools[0].raw, source);
    assert.equal(decodeCompression(tools[0].processed), source);

    assert.ok(result.frames.some(frame =>
        frame.event === "tool-end" && frame.status === "skipped"));
});