const test = require("node:test");
const assert = require("node:assert/strict");

const {
    resolveOutputTarget, projectOutputRanges
} = require("../ui/history-navigation");

const { projectDisplayOutput } = require("../ui/output-model");
const Prism = require("prismjs");

function range(start, end) {
    return { start, end };
}

function fixture() {
    const first = {
        id: "agent-tool-1", status: "done",
        rawOutputRanges: [range(10, 20)],
        processedOutputRanges: [range(5, 10)]
    };

    const second = {
        id: "agent-tool-2", status: "done",
        rawOutputRanges: [range(20, 30)],
        processedOutputRanges: [range(10, 15)]
    };

    const section = {
        id: "agent-section-1", status: "done",
        rawOutputRanges: [range(10, 30)],
        processedOutputRanges: [range(5, 15)],
        rawSectionOutputRanges: [],
        processedSectionOutputRanges: [],
        children: [first, second]
    };

    return { sections: [section], section, first, second };
}

test("Repeated tools resolve to distinct offsets in both output representations", () => {
    const { sections } = fixture();

    assert.deepEqual(resolveOutputTarget(sections, "agent-tool-1", "raw", 40), {
        kind: "exact", ranges: [range(10, 20)], message: ""
    });

    assert.deepEqual(resolveOutputTarget(sections, "agent-tool-2", "raw", 40), {
        kind: "exact", ranges: [range(20, 30)], message: ""
    });

    assert.deepEqual(resolveOutputTarget(sections, "agent-tool-1", "processed", 40), {
        kind: "exact", ranges: [range(5, 10)], message: ""
    });

    assert.deepEqual(resolveOutputTarget(sections, "agent-tool-2", "processed", 40), {
        kind: "exact", ranges: [range(10, 15)], message: ""
    });
});

test("Section navigation retains all independently owned output intervals", () => {
    const { sections, section } = fixture();

    section.rawOutputRanges = [range(10, 20), range(25, 30)];

    const result = resolveOutputTarget(sections, section.id, "raw", 40);

    assert.deepEqual(result.ranges, [range(10, 20), range(25, 30)]);

    result.ranges[0].start = 0;

    assert.equal(section.rawOutputRanges[0].start, 10);
});

test("Delayed processed output remains pending until its section finishes", () => {
    const { sections, section, first } = fixture();

    section.status = "running";
    first.processedOutputRanges = [];

    assert.equal(resolveOutputTarget(sections, first.id, "processed", 40).kind,
        "pending");

    first.processedOutputRanges.push(range(8, 12));

    assert.deepEqual(resolveOutputTarget(sections, first.id, "processed", 40), {
        kind: "exact", ranges: [range(8, 12)], message: ""
    });
});

test("An omitted tool can navigate to actual section-level output", () => {
    const { sections, section, first } = fixture();

    first.processedOutputRanges = [];
    section.outputStats = { omittedChars: 50 };
    section.processedSectionOutputRanges = [range(0, 5), range(20, 30)];

    const result = resolveOutputTarget(sections, first.id, "processed", 40);

    assert.equal(result.kind, "section-summary");
    assert.deepEqual(result.ranges, [range(20, 30)]);
    assert.match(result.message, /omitted/);
});

test("Omitted output falls back to a real section boundary", () => {
    const { sections, first } = fixture();

    first.processedOutputRanges = [];

    const result = resolveOutputTarget(sections, first.id, "processed", 40);

    assert.equal(result.kind, "boundary");
    assert.deepEqual(result.ranges, [range(5, 15)]);
    assert.match(result.message, /section boundary/);
});

test("Zero-budget sections can fall back to a neighbouring mapped section", () => {
    const { sections, section, first } = fixture();

    section.processedOutputRanges = [];
    first.processedOutputRanges = [];

    sections.push({
        id: "agent-section-2", status: "done",
        processedOutputRanges: [range(20, 25)], children: []
    });

    const result = resolveOutputTarget(sections, first.id, "processed", 40);

    assert.equal(result.kind, "boundary");
    assert.deepEqual(result.ranges, [range(20, 25)]);
    assert.match(result.message, /nearest mapped section/);
});

test("No output is invented when a zero-budget section has no mapped neighbours", () => {
    const { sections, section, first } = fixture();

    section.processedOutputRanges = [];
    first.processedOutputRanges = [];

    const result = resolveOutputTarget(sections, first.id, "processed", 40);

    assert.equal(result.kind, "unavailable");
    assert.deepEqual(result.ranges, []);
    assert.match(result.message, /available in Raw/);
});

test("Skipped tools without policy output never highlight unrelated successful tools", () => {
    const { sections, second } = fixture();

    second.status = "skipped";
    second.rawOutputRanges = [];
    second.processedOutputRanges = [];

    const result = resolveOutputTarget(sections, second.id, "raw", 40);

    assert.equal(result.kind, "unavailable");
    assert.deepEqual(result.ranges, []);
    assert.match(result.message, /skipped/);
});

test("Skipped tools prefer their section's actual error-policy output", () => {
    const { sections, section, second } = fixture();

    second.status = "skipped";
    second.rawOutputRanges = [];
    second.processedOutputRanges = [];

    section.rawSkipPolicyRanges = [range(30, 40)];
    section.processedSkipPolicyRanges = [range(15, 20)];

    assert.deepEqual(resolveOutputTarget(sections, second.id, "raw", 50), {
        kind: "skip-policy", ranges: [range(30, 40)],
        message: "Selected tool skipped · error policy"
    });

    assert.deepEqual(resolveOutputTarget(sections, second.id, "processed", 50), {
        kind: "skip-policy", ranges: [range(15, 20)],
        message: "Selected tool skipped · error policy"
    });
});

test("Completely omitted tools prefer their own footer entry over neighbouring output", () => {
    const { sections, section, first } = fixture();

    first.processedOutputRanges = [];
    section.processedOutputRanges = [];
    section.processedOmissionFooterRanges = [range(50, 75)];

    sections.push({
        id: "agent-section-2", status: "done",
        processedOutputRanges: [range(20, 40)], children: []
    });

    assert.deepEqual(resolveOutputTarget(sections, first.id, "processed", 100), {
        kind: "omission-footer", ranges: [range(50, 75)],
        message: "Selected output omitted · run footer"
    });

    assert.deepEqual(resolveOutputTarget(sections, first.id, "raw", 100), {
        kind: "exact", ranges: [range(10, 20)], message: ""
    });
});

test("Completely omitted sections navigate to their footer independently of their children", () => {
    const { sections, section } = fixture();

    section.processedOutputRanges = [];
    section.processedOmissionFooterRanges = [range(40, 65)];

    const result = resolveOutputTarget(sections, section.id, "processed", 100);

    assert.equal(result.kind, "omission-footer");
    assert.deepEqual(result.ranges, [range(40, 65)]);
});

test("Failed and interrupted tools retain direct ranges when output exists", () => {
    const { sections, first } = fixture();

    for (const status of ["failed", "interrupted"]) {
        first.status = status;

        assert.equal(resolveOutputTarget(sections, first.id, "raw", 40).kind,
            "exact");
    }
});

test("Unknown invocation identities and unsupported views cannot navigate", () => {
    const { sections, first } = fixture();

    assert.equal(resolveOutputTarget(sections, "missing", "raw", 40), null);
    assert.equal(resolveOutputTarget(sections, first.id, "other", 40), null);
});

test("Physical CRLF and CR coordinates map to normalized textarea coordinates", () => {
    const source = "First\r\nSecond\rThird\n";

    assert.deepEqual(projectOutputRanges(source, [
        range(7, 13), range(14, 19)
    ]), [range(6, 12), range(13, 18)]);
});

test("Unicode UTF-16 offsets are preserved across normalized line endings", () => {
    const source = "😀\r\nHello 😀";

    assert.deepEqual(projectOutputRanges(source, [
        range(4, 12)
    ]), [range(3, 11)]);
});

test("The LF half of a CRLF has no separate visible range", () => {
    assert.deepEqual(projectOutputRanges("a\r\nb", [
        range(2, 3)
    ]), []);
});

test("ANSI-stripped output selects visible text instead of escape parameters", () => {
    const source = "Before\r\n\x1b[32mGreen\x1b[0m\r\nAfter";
    const start = source.indexOf("\x1b");

    const display = projectDisplayOutput(source, [], Prism);

    assert.ok(display);
    assert.equal(display.text, "Before\nGreen\nAfter");

    const [selected] = projectOutputRanges(source, [
        range(start, start + 14)
    ], display.hiddenRanges);

    assert.equal(display.text.slice(selected.start, selected.end), "Green");
});

test("Entirely hidden ANSI sequences do not produce fabricated selections", () => {
    const source = "\x1b[31mRed\x1b[0m";
    const display = projectDisplayOutput(source, [], Prism);

    assert.deepEqual(projectOutputRanges(source, [
        range(0, 5), range(8, 12)
    ], display.hiddenRanges), []);
});

test("Ranges separated only by hidden styling merge in the visible representation", () => {
    const source = "Red\x1b[32mGreen";
    const display = projectDisplayOutput(source, [], Prism);

    assert.deepEqual(projectOutputRanges(source, [
        range(0, 3), range(8, 13)
    ], display.hiddenRanges), [range(0, 8)]);
});

test("Disjoint visible intervals remain separate", () => {
    assert.deepEqual(projectOutputRanges("One\nGap\nTwo", [
        range(0, 3), range(8, 11)
    ]), [range(0, 3), range(8, 11)]);
});

test("Invalid or overlapping physical ranges fail safely", () => {
    const source = "Example";

    for (const ranges of [
        [range(-1, 2)],
        [range(0, 20)],
        [range(2, 2)],
        [range(3, 5), range(4, 6)],
        [range(4, 6), range(0, 2)]
    ]) {
        assert.deepEqual(projectOutputRanges(source, ranges), []);
    }
});

test("Oversized output maps correctly without a syntax projection", () => {
    const line = "x".repeat(100) + "\r\n";
    const source = line.repeat(20000);
    const start = line.length * 19999;

    assert.deepEqual(projectOutputRanges(source, [
        range(start, source.length)
    ]), [range(101 * 19999, 101 * 20000)]);
});

test("A compression marker is navigable independently of its original raw length", () => {
    const raw = "Header\r\n" + "\r\n".repeat(10);
    const processed = "Header\r\n[BLANK_LINES count=10]\r\n";

    const [rawRange] = projectOutputRanges(raw, [
        range(8, raw.length)
    ]);

    const [processedRange] = projectOutputRanges(processed, [
        range(8, processed.length)
    ]);

    assert.equal(raw.replace(/\r\n/g, "\n").slice(rawRange.start, rawRange.end),
        "\n".repeat(10));

    assert.equal(processed.replace(/\r\n/g, "\n")
        .slice(processedRange.start, processedRange.end), "[BLANK_LINES count=10]\n");
});