const test = require("node:test");
const assert = require("node:assert/strict");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createOutputProcessor } = require("../agent/modules/text/output-processor");
const { SUMMARY_RESERVE } = require("../agent/modules/text/section-budget");
const { success, failure } = require("../agent/tools/tool-result");

const processor = require("../agent/modules/text/processor");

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

function execute(input, tools, cwd = process.cwd()) {
    const frames = [];

    return new Promise(resolve => {
        const result = processor.run({
            input, tools, cwd,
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

function sections(frames) {
    const results = [];
    let active = null;

    for (const frame of frames) {
        if (frame.event === "section-start") {
            assert.equal(active, null);

            active = {
                id: frame.sectionId,
                frames: []
            };
        } else if (frame.event === "section-end" &&
            active?.id === frame.sectionId) {
            results.push({
                id: active.id,
                status: frame.status,
                stats: frame.outputStats,
                raw: raw(active.frames),
                processed: processed(active.frames)
            });

            active = null;
        } else if (active && !frame.event) {
            active.frames.push(frame);
        }
    }

    assert.equal(active, null);

    return results;
}

test("line limits operate independently without a section character budget", () => {
    const { output, frames } = fixture();

    output.beginSection({
        maxLineLength: 5
    });

    output.write("abcdefghij\r\n");
    output.write("short\n");
    output.write("last");

    const stats = output.endSection();

    assert.equal(raw(frames), "abcdefghij\r\nshort\nlast");
    assert.ok(processed(frames).startsWith("abcd\u2026\r\nshort\nlast"));
    assert.match(processed(frames), /Lines truncated: 1/);
    assert.match(processed(frames), /Characters omitted by line truncation: 6/);

    assert.equal(stats.truncatedLines, 1);
    assert.equal(stats.truncatedChars, 6);
    assert.equal(stats.omittedChars, 0);
    assert.equal(stats.emittedChars, processed(frames).length);
    assert.equal(output.getBufferedChars(), 0);
});

test("start truncation preserves the end of streamed oversized lines", () => {
    const { output, frames } = fixture({
        maxBufferedChars: 8
    });

    output.beginSection({
        maxLineLength: 6,
        truncateDirection: "start"
    });

    const source = "0123456789".repeat(100);

    for (let offset = 0; offset < source.length; offset += 13) {
        output.write(source.slice(offset, offset + 13));
    }

    const stats = output.endSection();

    assert.equal(raw(frames), source);
    assert.ok(processed(frames).startsWith("\u202656789"));
    assert.equal(stats.truncatedLines, 1);
    assert.equal(stats.truncatedChars, 995);
    assert.equal(stats.compactLines, 1);
});

test("line truncation occurs after compression and preserves the complete group", () => {
    const { output, frames } = fixture();

    output.beginSection({
        combineLines: true,
        maxLineLength: 10,
        truncateDirection: "start"
    });

    const shared = "a/long/shared/path/to/a/generated/file/";
    const source = ["A", "B", "C", "D"].map(letter =>
        shared + letter.repeat(80) + "\n"
    ).join("");

    output.write(source);

    const stats = output.endSection();
    const encoded = processed(frames);

    assert.equal(raw(frames), source);
    assert.match(encoded, /^\[COMMON_PREFIX count=4 prefix=/);

    const lines = encoded.split(/\r\n|\r|\n/);

    assert.ok(lines[0].length > 10);

    for (const [index, letter] of ["A", "B", "C", "D"].entries()) {
        assert.equal(lines[index + 1], "|\u2026" + letter.repeat(8));
        assert.equal(lines[index + 1].length, 10);
    }

    assert.equal(stats.truncatedLines, 4);
    assert.equal(stats.truncatedChars, 4 * 72);
    assert.equal(stats.compactLines, 4);
    assert.equal(stats.omittedChars, 0);
});

test("blank-line compression metadata is exempt from the line limit", () => {
    const { output, frames } = fixture();

    output.beginSection({
        combineLines: true,
        maxLineLength: 1
    });

    output.write("\r\n".repeat(8));

    const stats = output.endSection();

    assert.equal(raw(frames), "\r\n".repeat(8));
    assert.equal(processed(frames), "[BLANK_LINES count=8]\r\n");
    assert.equal(stats.truncatedLines, 0);
});

test("tool flushes preserve cumulative budget state and reserve one summary", () => {
    const { output, frames } = fixture();

    const limit = SUMMARY_RESERVE + 100;
    const first = "a".repeat(100);
    const second = "b".repeat(1000);
    const third = "after exhaustion\n";

    output.beginSection({
        maxOutputChars: limit
    });

    output.write(first);
    output.flush();

    assert.equal(processed(frames), first);

    output.write(second);
    output.flush();

    output.write(third);
    output.flush();

    assert.equal(processed(frames), first);

    const stats = output.endSection();

    assert.equal(raw(frames), first + second + third);
    assert.equal(stats.omittedChars, second.length + third.length);
    assert.equal(stats.truncatedChars, 0);
    assert.equal(stats.emittedChars, processed(frames).length);
    assert.ok(stats.emittedChars <= limit);

    assert.equal(
        (processed(frames).match(/\[SECTION OUTPUT SUMMARY\]/g) || []).length,
        1
    );
});

test("an exactly fitting section releases its reserved tail unchanged", () => {
    const { output, frames } = fixture();

    output.beginSection({
        maxOutputChars: 100
    });

    output.write("a".repeat(60));
    output.flush();

    output.write("b".repeat(40));
    output.flush();

    const stats = output.endSection();

    assert.equal(raw(frames), "a".repeat(60) + "b".repeat(40));
    assert.equal(processed(frames), raw(frames));
    assert.equal(stats.omittedChars, 0);
    assert.equal(stats.summaryChars, 0);
    assert.equal(stats.emittedChars, 100);
});

test("structural output counts toward the budget but bypasses line truncation", () => {
    const { output, frames } = fixture();

    const structural = "[GENERATED STRUCTURAL METADATA]\r\n";
    const content = "abcdefghij\n";

    output.beginSection({
        maxOutputChars: 1000,
        maxLineLength: 3
    });

    output.write(structural, {
        kind: "structural"
    });

    output.write(content);

    const stats = output.endSection();

    assert.equal(raw(frames), structural + content);
    assert.ok(processed(frames).startsWith(structural + "ab\u2026\n"));

    assert.equal(stats.truncatedLines, 1);
    assert.equal(stats.truncatedChars, 8);
    assert.equal(stats.omittedChars, 0);

    assert.equal(
        stats.emittedChars - stats.summaryChars,
        structural.length + 4
    );
});

test("compression groups are never partially forwarded under a section budget", () => {
    const shared = "a/long/shared/path/to/a/generated/file/";

    const source = ["A", "B", "C"].map(letter =>
        shared + letter.repeat(200) + "\n"
    ).join("");

    const unlimited = fixture();

    unlimited.output.beginSection({
        combineLines: true
    });

    unlimited.output.write(source);
    unlimited.output.endSection();

    const encoded = processed(unlimited.frames);

    assert.match(encoded, /^\[COMMON_PREFIX count=3 prefix=/);

    const { output, frames } = fixture();

    output.beginSection({
        combineLines: true,
        maxOutputChars: 150
    });

    output.write(source);

    const stats = output.endSection();

    assert.equal(raw(frames), source);
    assert.equal(stats.omittedChars, encoded.length);
    assert.doesNotMatch(processed(frames), /COMMON_PREFIX|\|AAA|\|BBB|\|CCC/);
    assert.ok(processed(frames).length <= 150);
});

test("line and section omission counts do not double-count the removed content", () => {
    const { output, frames } = fixture();

    const source = "a".repeat(1000) + "\n";

    output.beginSection({
        maxLineLength: 10,
        maxOutputChars: 0
    });

    output.write(source);

    const stats = output.endSection();

    assert.equal(raw(frames), source);
    assert.equal(processed(frames), "");

    assert.equal(stats.truncatedLines, 1);
    assert.equal(stats.truncatedChars, 991);
    assert.equal(stats.omittedChars, 11);
    assert.equal(stats.emittedChars, 0);
    assert.equal(stats.summaryMode, "none");
});

test("diagnostics and events bypass even a zero-character budget", () => {
    const { output, frames } = fixture();

    output.beginSection({
        maxOutputChars: 0
    });

    output.write("human output\n");

    output.write('{"diagnostic":"example"}\r\n', {
        stream: "diagnostic"
    });

    output.write("", {
        stream: "ui",
        event: "example"
    });

    const stats = output.endSection();

    assert.equal(raw(frames), "human output\n");
    assert.equal(processed(frames), "");
    assert.equal(stats.omittedChars, "human output\n".length);

    assert.equal(
        frames.find(frame => frame.stream === "diagnostic").text,
        '{"diagnostic":"example"}\r\n'
    );

    assert.ok(frames.some(frame => frame.event === "example"));
});

test("section boundaries reset all limit settings and accounting", () => {
    const { output, frames } = fixture();

    output.beginSection({
        maxLineLength: 3,
        maxOutputChars: 0
    });

    output.write("abcdef\n");

    const first = output.endSection();
    const boundary = frames.length;

    output.beginSection({});

    output.write("abcdef\n");

    const second = output.endSection();

    assert.equal(first.truncatedLines, 1);
    assert.equal(first.truncatedChars, 4);
    assert.equal(first.omittedChars, 4);
    assert.equal(second, null);

    assert.equal(processed(frames.slice(0, boundary)), "");
    assert.equal(processed(frames.slice(boundary)), "abcdef\n");
    assert.equal(output.getBufferedChars(), 0);
});

test("Agent applies cumulative limits across returned and streamed tools", async () => {
    const limit = SUMMARY_RESERVE + 40;

    const first = "a".repeat(40);
    const second = "b".repeat(1000) + "\n";

    const result = await execute([
        { type: "section", args: { maxOutputChars: String(limit) } },
        { type: "returned" },
        { type: "streamed" },
        { type: "section", args: {} },
        { type: "returned" }
    ], {
        returned: {
            run() {
                return success(first);
            }
        },
        streamed: {
            run(value, context) {
                for (let offset = 0; offset < second.length; offset += 13) {
                    context.onOutput(second.slice(offset, offset + 13), {
                        stream: "processed"
                    });
                }

                return success();
            }
        }
    });

    assert.equal(result.exit.code, 0);

    const results = sections(result.frames);

    assert.equal(results.length, 2);
    assert.equal(results[0].status, "done");
    assert.equal(results[0].raw, first + second);

    assert.equal(results[0].stats.omittedChars, second.length);
    assert.ok(results[0].processed.length <= limit);
    assert.equal(results[0].stats.emittedChars, results[0].processed.length);

    assert.equal(results[1].raw, first);
    assert.equal(results[1].processed, first);
    assert.equal(results[1].stats, undefined);

    assert.ok(result.frames.filter(frame =>
        frame.event === "tool-end").every(frame => frame.status === "done"));
});

test("a filesystem write still succeeds after complete output exhaustion", async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-budget-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true,
        force: true
    }));

    const target = path.join(directory, "written-after-exhaustion.txt");

    const result = await execute([
        { type: "section", args: { maxOutputChars: "0" } },
        { type: "noisy" },
        { type: "writeFixture" }
    ], {
        noisy: {
            run() {
                return success("x".repeat(100000));
            }
        },
        writeFixture: {
            run() {
                fs.writeFileSync(target, "Write succeeded.");

                return success("FILE_WRITTEN\n");
            }
        }
    }, directory);

    assert.equal(result.exit.code, 0);
    assert.equal(fs.readFileSync(target, "utf8"), "Write succeeded.");

    const [section] = sections(result.frames);

    assert.equal(section.processed, "");
    assert.ok(section.raw.endsWith("FILE_WRITTEN\n"));
    assert.equal(section.stats.omittedChars, 100013);
    assert.equal(section.status, "done");

    assert.ok(result.frames.filter(frame =>
        frame.event === "tool-end").every(frame => frame.status === "done"));

    // The run envelope is not part of the section's output budget.
    assert.match(processed(result.frames), /RUN SUFFIX/);
});

test("failed sections finalize their omission statistics before recovery", async () => {
    const result = await execute([
        { type: "section", args: {
            maxOutputChars: "0",
            error: "skip-section"
        } },
        { type: "failing" },
        { type: "unreachable" },
        { type: "section", args: {} },
        { type: "recovery" }
    ], {
        failing: {
            run(value, context) {
                context.onOutput("hidden output\n", {
                    stream: "processed"
                });

                return failure("Expected failure");
            }
        },
        unreachable: {
            run() {
                throw new Error("Unexpected execution");
            }
        },
        recovery: {
            run() {
                return success("RECOVERED\n");
            }
        }
    });

    assert.equal(result.exit.code, 1);

    const results = sections(result.frames);

    assert.equal(results.length, 2);
    assert.equal(results[0].status, "failed");
    assert.equal(results[0].processed, "");
    assert.match(results[0].raw, /Expected failure/);
    assert.equal(results[0].stats.omittedChars, results[0].raw.length);

    assert.equal(results[1].processed, "RECOVERED\n");
    assert.equal(results[1].stats, undefined);
});

test("interrupted sections finalize accepted output and omission statistics", async () => {
    const result = await execute([
        { type: "section", args: {
            maxOutputChars: "0",
            maxLineLength: "3"
        } },
        { type: "interrupt" }
    ], {
        interrupt: {
            run(value, context) {
                context.onOutput("abcdef", {
                    stream: "processed"
                });

                assert.equal(processor.stop().ok, true);

                return success();
            }
        }
    });

    assert.equal(result.exit.signal, "stopped");

    const [section] = sections(result.frames);

    assert.equal(section.raw, "abcdef");
    assert.equal(section.processed, "");
    assert.equal(section.stats.omittedChars, 3);
    assert.equal(section.stats.truncatedLines, 1);
    assert.equal(section.stats.truncatedChars, 4);
});