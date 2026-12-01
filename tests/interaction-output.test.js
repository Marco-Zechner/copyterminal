const test = require("node:test");
const assert = require("node:assert/strict");

const { createInteractionOutput } = require("../shell/interaction-output");
const { createOutputProcessor } = require("../agent/modules/text/output-processor");

function fixture() {
    const frames = [];

    const interaction = createInteractionOutput((text, metadata) => {
        frames.push({ text, ...metadata });
    });

    return { interaction, frames };
}

test("Submitting input after a partial prompt emits only a processed newline", () => {
    const f = fixture();

    f.interaction.observe("First ");
    f.interaction.observe("number: ");
    f.interaction.lineSubmitted();

    assert.deepEqual(f.frames, [{
        text: "",
        stream: "processed",
        kind: "content",
        inputSubmission: true,
        processedText: "\r\n"
    }]);
});

test("No newline is added before any output or after an already complete line", () => {
    const f = fixture();

    f.interaction.lineSubmitted();

    for (const ending of ["\n", "\r\n", "\r"]) {
        f.interaction.observe("Enter number:" + ending);
        f.interaction.lineSubmitted();
    }

    assert.deepEqual(f.frames, []);
});

test("Consecutive submissions cannot insert redundant line boundaries", () => {
    const f = fixture();

    f.interaction.observe("FIRST> ");
    f.interaction.lineSubmitted();
    f.interaction.lineSubmitted();

    assert.equal(f.frames.length, 1);

    f.interaction.observe("SECOND> ");
    f.interaction.lineSubmitted();

    assert.equal(f.frames.length, 2);
});

test("ANSI styling after a line ending does not create a partial line", () => {
    const f = fixture();

    f.interaction.observe("\x1b[32mCompleted\r\n");
    f.interaction.observe("\x1b[0m");
    f.interaction.lineSubmitted();

    assert.equal(f.frames.length, 0);

    f.interaction.observe("\x1b[33mProceed (Y/n)? \x1b[0m");
    f.interaction.lineSubmitted();

    assert.equal(f.frames.length, 1);
});

function processorFixture(settings = {}) {
    const frames = [];

    const processor = createOutputProcessor({
        onOutput: (text, metadata) => frames.push({ text, ...metadata })
    });

    const interaction = createInteractionOutput(processor.write);

    processor.beginSection(settings, "section");
    processor.setToolOwner("tool");

    function output(text) {
        processor.write(text);
        interaction.observe(text);
    }

    function finish() {
        processor.endSection();

        return {
            raw: frames.map(frame => frame.text).join(""),
            processed: frames.map(frame => frame.processedText ?? frame.text).join("")
        };
    }

    return { frames, interaction, output, finish };
}

test("Agent preserves Raw output while separating interactive Processed lines", () => {
    const f = processorFixture();

    f.output("FIRST> ");
    f.interaction.lineSubmitted();
    f.output("SECOND> ");
    f.interaction.lineSubmitted();
    f.output("RESULT=42\n");

    assert.deepEqual(f.finish(), {
        raw: "FIRST> SECOND> RESULT=42\n",
        processed: "FIRST> \r\nSECOND> \r\nRESULT=42\n"
    });

    for (const frame of f.frames) {
        if (!frame.processedText) continue;

        assert.equal(frame.outputOwner.sectionId, "section");
        assert.equal(frame.outputOwner.toolId, "tool");
    }
});

test("Processed interaction line boundaries obey a zero section budget", () => {
    const f = processorFixture({ maxOutputChars: 0 });

    f.output("Enter number: ");
    f.interaction.lineSubmitted();
    f.output("RESULT=42\n");

    assert.deepEqual(f.finish(), {
        raw: "Enter number: RESULT=42\n",
        processed: ""
    });
});

test("Processed line boundaries participate in finite section budgets", () => {
    const f = processorFixture({ maxOutputChars: 5 });

    f.output("A");
    f.interaction.lineSubmitted();
    f.output("B\n");

    assert.deepEqual(f.finish(), {
        raw: "AB\n",
        processed: "A\r\nB\n"
    });
});

test("Recorded answers appear in Processed output but never in Raw output", () => {
    const f = processorFixture();

    f.output("FIRST> ");
    f.interaction.lineSubmitted("19\r\n");
    f.output("SECOND> ");
    f.interaction.lineSubmitted("23\r\n");
    f.output("RESULT=42\n");

    assert.deepEqual(f.finish(), {
        raw: "FIRST> SECOND> RESULT=42\n",
        processed: "FIRST> 19\r\nSECOND> 23\r\nRESULT=42\n"
    });

    for (const frame of f.frames) {
        if (!frame.processedText) continue;

        assert.equal(frame.outputOwner.sectionId, "section");
        assert.equal(frame.outputOwner.toolId, "tool");
    }
});

test("Recorded input works without a prompt and supports empty lines", () => {
    const f = processorFixture();

    f.interaction.lineSubmitted("silent-input\r\n");
    f.output("Completed\n");
    f.interaction.lineSubmitted("\r\n");

    assert.deepEqual(f.finish(), {
        raw: "Completed\n",
        processed: "silent-input\r\nCompleted\n\r\n"
    });
});

test("Recorded input consumes the existing processed output budget", () => {
    const f = processorFixture({ maxOutputChars: 0 });

    f.output("Enter number: ");
    f.interaction.lineSubmitted("19\r\n");
    f.output("RESULT=42\n");

    assert.deepEqual(f.finish(), {
        raw: "Enter number: RESULT=42\n",
        processed: ""
    });
});

test("Interaction formatting state is independent for each process", () => {
    const first = fixture();
    const second = fixture();

    first.interaction.observe("FIRST> ");
    second.interaction.lineSubmitted();

    assert.equal(second.frames.length, 0);

    first.interaction.lineSubmitted();

    assert.equal(first.frames.length, 1);
});