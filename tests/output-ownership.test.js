const test = require("node:test");
const assert = require("node:assert/strict");

const { createGroupEmitter, createOutputProcessor, MAX_BATCH_SPANS } =
    require("../agent/modules/text/output-processor");

const { createSectionBudget } = require("../agent/modules/text/section-budget");
const { run } = require("../agent/modules/text/processor");
const { success, failure } = require("../agent/tools/tool-result");

function owner(sectionId, toolId = null) {
    return { sectionId, toolId };
}

function record(text, kind = "content", ending = "") {
    return { text, kind, ending, continued: false, final: true };
}

function fixture(options = {}) {
    const frames = [];

    const processor = createOutputProcessor({
        ...options,
        onOutput: (text, metadata) => frames.push({ text, ...metadata })
    });

    return { processor, frames };
}

function visible(frames, field, expectedOwner) {
    return frames.filter(frame => {
        if (frame.event || frame.stream === "diagnostic") return false;

        const actual = frame.outputOwner;

        return expectedOwner === null ? actual === undefined
            : actual?.sectionId === expectedOwner.sectionId
                && actual.toolId === expectedOwner.toolId;
    }).map(frame => frame[field] ?? "").join("");
}

function allText(frames, field) {
    return frames.filter(frame => !frame.event && frame.stream !== "diagnostic")
        .map(frame => frame[field] ?? "").join("");
}

test("The group emitter never combines different owners into one frame", () => {
    const first = owner("section", "first");
    const second = owner("section", "second");
    const frames = [];

    const emitter = createGroupEmitter({
        onText: (text, spans, outputOwner) => {
            frames.push({ text, spans, outputOwner });
        }
    });

    emitter.emitGroup([record("First")], first);
    emitter.emitGroup([record(" continuation")], first);

    emitter.emitGroup([record("Second")], second);
    emitter.emitGroup([record("Unowned")]);
    emitter.flush();

    assert.deepEqual(frames, [
        { text: "First continuation", spans: [], outputOwner: first },
        { text: "Second", spans: [], outputOwner: second },
        { text: "Unowned", spans: [], outputOwner: null }
    ]);
});

test("Oversized atomic groups preserve their owner without splitting", () => {
    const first = owner("section", "first");
    const second = owner("section", "second");
    const frames = [];

    const emitter = createGroupEmitter({
        maxBatchChars: 4,
        onText: (text, spans, outputOwner) => {
            frames.push({ text, spans, outputOwner });
        }
    });

    emitter.emitGroup([record("abc")], first);
    emitter.emitGroup([record("def"), record("ghi")], second);
    emitter.emitGroup([record("end")], first);
    emitter.flush();

    assert.deepEqual(frames.map(frame => [frame.text, frame.outputOwner]), [
        ["abc", first],
        ["defghi", second],
        ["end", first]
    ]);
});

test("Ownership survives syntax decoration overflow", () => {
    const expectedOwner = owner("section", "tool");
    const records = [];
    const frames = [];

    for (let index = 0; index <= MAX_BATCH_SPANS; index++) {
        records.push(record("x", "structural"), record("y"));
    }

    const emitter = createGroupEmitter({
        onText: (text, spans, outputOwner) => {
            frames.push({ text, spans, outputOwner });
        }
    });

    emitter.emitGroup(records, expectedOwner);
    emitter.flush();

    assert.deepEqual(frames, [{
        text: "xy".repeat(MAX_BATCH_SPANS + 1),
        spans: null,
        outputOwner: expectedOwner
    }]);
});

test("The section budget preserves ownership when releasing held groups", () => {
    const first = owner("section", "first");
    const second = owner("section", "second");
    const frames = [];

    const budget = createSectionBudget({
        maxOutputChars: 100,
        onGroup: (records, outputOwner) => {
            frames.push({ records, outputOwner });
        }
    });

    budget.writeGroup([record("First")], first);
    budget.writeGroup([record("Second")], second);

    assert.equal(frames.length, 0);

    const stats = budget.finish();

    assert.equal(stats.omittedChars, 0);
    assert.deepEqual(frames.map(frame => frame.outputOwner), [first, second]);

    assert.equal(frames.flatMap(frame => frame.records)
        .map(item => item.text + item.ending).join(""), "FirstSecond");
});

test("Raw and Processed output preserve independent tool ownership", () => {
    const { processor, frames } = fixture();

    processor.write("Run header\r\n", { kind: "structural" });

    processor.beginSection({}, "section");
    processor.setToolOwner("first");

    processor.write("Tool header\r\n", { kind: "structural" });
    processor.write("First 😀\r");
    processor.write("\n");

    processor.setToolOwner("second");
    processor.write("Second\n");

    processor.setToolOwner(null);
    processor.write("Section footer\n", { kind: "structural" });

    processor.endSection();
    processor.write("Run footer\n", { kind: "structural" });

    for (const field of ["text", "processedText"]) {
        assert.equal(visible(frames, field, owner("section", "first")),
            "Tool header\r\nFirst 😀\r\n");

        assert.equal(visible(frames, field, owner("section", "second")), "Second\n");

        assert.equal(visible(frames, field, owner("section")), "Section footer\n");

        assert.equal(visible(frames, field, null), "Run header\r\nRun footer\n");
    }
});

test("Delayed processed output belongs to the original tool after tool-end events", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxOutputChars: 100 }, "section");

    processor.setToolOwner("first");
    processor.write("First result\r\n");
    processor.setToolOwner(null);
    processor.write("", { stream: "ui", event: "tool-end", toolId: "first" });

    processor.setToolOwner("second");
    processor.write("Second result\r\n");
    processor.setToolOwner(null);
    processor.write("", { stream: "ui", event: "tool-end", toolId: "second" });

    assert.equal(allText(frames, "processedText"), "");

    processor.endSection();

    const firstEnd = frames.findIndex(frame => frame.event === "tool-end");
    const firstProcessed = frames.findIndex(frame =>
        frame.outputOwner?.toolId === "first" && frame.processedText);

    assert.ok(firstProcessed > firstEnd);

    assert.equal(visible(frames, "processedText", owner("section", "first")),
        "First result\r\n");

    assert.equal(visible(frames, "processedText", owner("section", "second")),
        "Second result\r\n");

    assert.equal(allText(frames, "processedText"), allText(frames, "text"));
});

test("Partial lines are finalized with their original owner at tool boundaries", () => {
    const { processor, frames } = fixture();

    processor.beginSection({}, "section");

    processor.setToolOwner("first");
    processor.write("Unterminated first");

    processor.setToolOwner("second");
    processor.write("Second\r\n");

    processor.endSection();

    assert.equal(visible(frames, "processedText", owner("section", "first")),
        "Unterminated first");

    assert.equal(visible(frames, "processedText", owner("section", "second")),
        "Second\r\n");

    assert.equal(allText(frames, "processedText"), "Unterminated firstSecond\r\n");
});

test("Blank-line and common-prefix compression retain complete group ownership", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ combineLines: true }, "section");

    processor.setToolOwner("first");
    processor.write("\r\n".repeat(10));

    processor.setToolOwner("second");

    const prefix = "A sufficiently long common prefix: ";

    processor.write(Array.from({ length: 10 }, (_, index) =>
        prefix + index + "\r\n").join(""));

    processor.endSection();

    assert.equal(visible(frames, "processedText", owner("section", "first")),
        "[BLANK_LINES count=10]\r\n");

    const second = visible(frames, "processedText", owner("section", "second"));

    assert.ok(second.startsWith("[COMMON_PREFIX count=10 "));
    assert.ok(second.endsWith("|9\r\n"));
    assert.ok(!second.includes("BLANK_LINES"));
});

test("Line truncation belongs to the tool while its aggregate summary belongs to the section", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxLineLength: 8 }, "section");
    processor.setToolOwner("tool");

    processor.write("abcdefghijklmnopqrstuvwxyz\r\n");
    processor.setToolOwner(null);

    processor.endSection();

    assert.equal(visible(frames, "text", owner("section", "tool")),
        "abcdefghijklmnopqrstuvwxyz\r\n");

    assert.equal(visible(frames, "processedText", owner("section", "tool")),
        "abcdefg…\r\n");

    const summary = visible(frames, "processedText", owner("section"));

    assert.ok(summary.includes("[SECTION OUTPUT SUMMARY]"));
    assert.ok(summary.includes("Lines truncated: 1"));
});

test("Completely omitted tools do not receive invented processed ranges", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxOutputChars: 1 }, "section");
    processor.setToolOwner("first");
    processor.write("First omitted result\n");

    processor.setToolOwner("second");
    processor.write("Second omitted result\n");

    processor.endSection();

    assert.equal(visible(frames, "text", owner("section", "first")),
        "First omitted result\n");

    assert.equal(visible(frames, "text", owner("section", "second")),
        "Second omitted result\n");

    assert.equal(visible(frames, "processedText", owner("section", "first")), "");
    assert.equal(visible(frames, "processedText", owner("section", "second")), "");

    assert.equal(visible(frames, "processedText", owner("section")), "…");

    assert.equal(allText(frames, "processedText"), "…");
});

test("Zero-budget sections emit no processed ownership frames", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxOutputChars: 0 }, "section");
    processor.setToolOwner("tool");

    processor.write("Omitted result\n");

    const stats = processor.endSection();

    assert.ok(stats.omittedChars > 0);
    assert.equal(stats.summaryMode, "none");
    assert.equal(allText(frames, "processedText"), "");

    assert.equal(visible(frames, "text", owner("section", "tool")),
        "Omitted result\n");
});

test("Diagnostics and execution events do not acquire human-readable output ownership", () => {
    const { processor, frames } = fixture();

    processor.beginSection({}, "section");
    processor.setToolOwner("tool");

    processor.write('{"diagnostic":"example"}', { stream: "diagnostic" });

    processor.write("", {
        stream: "ui", event: "tool-start", toolId: "tool"
    });

    processor.endSection();

    assert.equal(frames.length, 2);

    for (const frame of frames) {
        assert.equal(frame.outputOwner, undefined);
        assert.equal(frame.processedText, undefined);
    }
});

test("Section boundaries reset tool ownership without affecting output text", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxOutputChars: 100 }, "first-section");
    processor.setToolOwner("first-tool");
    processor.write("First\n");

    processor.beginSection({}, "second-section");

    processor.write("Section output\n");

    processor.setToolOwner("second-tool");
    processor.write("Second\n");

    processor.endSection();
    processor.write("Run output\n");

    for (const field of ["text", "processedText"]) {
        assert.equal(visible(frames, field, owner("first-section", "first-tool")), "First\n");

        assert.equal(visible(frames, field, owner("second-section")), "Section output\n");

        assert.equal(visible(frames, field, owner("second-section", "second-tool")), "Second\n");

        assert.equal(visible(frames, field, null), "Run output\n");
    }
});

test("Actual execution retains distinct ownership for repeated identical tools", async () => {
    const frames = [];

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input: [
                { type: "section", args: { title: "Repeated", maxOutputChars: 100 } },
                { type: "echo", value: "Same" },
                { type: "echo", value: "Same" }
            ],
            cwd: process.cwd(),
            tools: {
                echo: { run: () => success("Same\r\n") }
            },
            onOutput: (text, metadata) => frames.push({ text, ...metadata }),
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    assert.equal(exit.code, 0);

    for (const field of ["text", "processedText"]) {
        assert.equal(visible(frames, field, owner("agent-section-1", "agent-tool-1")),
            "Same\r\n");

        assert.equal(visible(frames, field, owner("agent-section-1", "agent-tool-2")),
            "Same\r\n");
    }

    const secondEnd = frames.findIndex(frame =>
        frame.event === "tool-end" && frame.toolId === "agent-tool-2");

    const firstProcessed = frames.findIndex(frame =>
        frame.outputOwner?.toolId === "agent-tool-1" && frame.processedText);

    assert.ok(firstProcessed > secondEnd);
});

test("Failed tools own their errors while skipped tools own no output", async () => {
    const frames = [];

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input: [
                { type: "section", args: { error: "stop" } },
                { type: "echo", value: "Fail" },
                { type: "echo", value: "Skipped" }
            ],
            cwd: process.cwd(),
            tools: {
                echo: { run: () => failure("Intentional failure") }
            },
            onOutput: (text, metadata) => frames.push({ text, ...metadata }),
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    assert.equal(exit.code, 1);

    for (const field of ["text", "processedText"]) {
        assert.match(visible(frames, field, owner("agent-section-1", "agent-tool-1")),
            /\[Tool error\] Intentional failure/);

        assert.equal(visible(frames, field, owner("agent-section-1", "agent-tool-2")), "");

        assert.match(visible(frames, field, owner("agent-section-1")),
            /\[Error policy\]/);
    }

    assert.ok(frames.some(frame =>
        frame.event === "tool-end"
        && frame.toolId === "agent-tool-2"
        && frame.status === "skipped"));
});