const test = require("node:test");
const assert = require("node:assert/strict");

const { enumerate, getInputRange } = require("../agent/execution-identity");
const { run } = require("../agent/modules/text/processor");
const { success } = require("../agent/tools/tool-result");

function collect(input) {
    return [...enumerate(input)];
}

function describe(input) {
    return collect(input).map(({ kind, id, sectionId, moduleIndex }) =>
        [kind, id, sectionId, moduleIndex]);
}

test("Boundary text and empty input do not create execution entries", () => {
    assert.deepEqual(collect(null), []);
    assert.deepEqual(collect([]), []);
    assert.deepEqual(collect([
        null,
        { type: "text", value: "Before" },
        { type: "unknown", value: " \r\n " },
        { type: "text", value: "After" }
    ]), []);
});

test("An implicit section has an identity but no invented source module", () => {
    const input = [
        { type: "text", value: "Before" },
        { type: "echo", value: "Example" }
    ];

    const entries = collect(input);

    assert.deepEqual(describe(input), [
        ["section", "agent-section-0", "agent-section-0", null],
        ["tool", "agent-tool-1", "agent-section-0", 1]
    ]);

    assert.equal(entries[0].module, null);
    assert.equal(entries[0].implicit, true);
    assert.equal(getInputRange(entries[0], "Example"), null);
    assert.equal(entries[1].module, input[1]);
});

test("Repeated identical invocations receive distinct identities and module indices", () => {
    const input = [
        { type: "text", value: "Prefix" },
        { type: "echo", value: "Same" },
        { type: "unknown", value: "Unknown content" },
        { type: "echo", value: "Same" },
        { type: "section", args: { title: "Next" } },
        { type: "echo", value: "Same" },
        { type: "text", value: "Suffix" }
    ];

    assert.deepEqual(describe(input), [
        ["section", "agent-section-0", "agent-section-0", null],
        ["tool", "agent-tool-1", "agent-section-0", 1],
        ["unknown", null, "agent-section-0", 2],
        ["tool", "agent-tool-2", "agent-section-0", 3],
        ["section", "agent-section-1", "agent-section-1", 4],
        ["tool", "agent-tool-3", "agent-section-1", 5]
    ]);
});

test("Explicit sections including empty sections retain their original order", () => {
    const input = [
        { type: "section", args: { title: "Empty" } },
        { type: "section", args: { title: "Same" } },
        { type: "echo", value: "Example" },
        { type: "section", args: { title: "Same" } }
    ];

    assert.deepEqual(describe(input), [
        ["section", "agent-section-1", "agent-section-1", 0],
        ["section", "agent-section-2", "agent-section-2", 1],
        ["tool", "agent-tool-1", "agent-section-2", 2],
        ["section", "agent-section-3", "agent-section-3", 3]
    ]);
});

test("Input ranges preserve original UTF-16 offsets and mixed physical line endings", () => {
    const prefix = "Prefix 😀\r\n";
    const command = "~~:echo Same";
    const source = prefix + command + "\r\n" + command + "\n";

    const first = prefix.length;
    const second = first + command.length + 2;

    const input = [
        { type: "text", value: prefix },
        { type: "echo", sourceStart: first, sourceEnd: first + command.length },
        { type: "echo", sourceStart: second, sourceEnd: second + command.length }
    ];

    const [, firstInvocation, secondInvocation] = collect(input);
    const firstRange = getInputRange(firstInvocation, source);
    const secondRange = getInputRange(secondInvocation, source);

    assert.notDeepEqual(firstRange, secondRange);

    assert.equal(source.slice(firstRange.start, firstRange.end), command);
    assert.equal(source.slice(secondRange.start, secondRange.end), command);

    assert.equal(firstRange.start, prefix.length);
    assert.equal(secondRange.start, second);
});

test("Missing invalid and out-of-bounds ranges remain explicitly unavailable", () => {
    for (const module of [
        {},
        { sourceStart: -1, sourceEnd: 3 },
        { sourceStart: 2, sourceEnd: 1 },
        { sourceStart: 2, sourceEnd: 2 },
        { sourceStart: 0.5, sourceEnd: 2 },
        { sourceStart: 0, sourceEnd: 4 },
        { sourceStart: 0, sourceEnd: Infinity }
    ]) {
        assert.equal(getInputRange({ module }, "abc"), null);
    }

    assert.equal(getInputRange({
        module: { sourceStart: 0, sourceEnd: 3 }
    }, null), null);

    assert.equal(getInputRange(null, "abc"), null);
});

test("Enumeration and range lookup never modify parser modules", () => {
    const module = Object.freeze({
        type: "echo", value: "Example",
        sourceStart: 0, sourceEnd: 7
    });

    const input = Object.freeze([module]);

    const [, invocation] = collect(input);

    assert.equal(invocation.module, module);
    assert.deepEqual(getInputRange(invocation, "Example"), { start: 0, end: 7 });
    assert.equal(module.id, undefined);
});

test("Actual backend execution emits the identities from the shared plan", async () => {
    const input = [
        { type: "text", value: "Before" },
        { type: "echo", value: "Same" },
        { type: "unknown", value: "Ignored content" },
        { type: "echo", value: "Same" },
        { type: "section", args: { title: "Next" } },
        { type: "echo", value: "Same" },
        { type: "text", value: "After" }
    ];

    const events = [];

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input, cwd: process.cwd(),
            tools: {
                echo: { run: () => success("Example\r\n") }
            },
            onOutput(_text, metadata) {
                if (metadata?.event) events.push(metadata);
            },
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    assert.equal(exit.code, 0);

    const expected = collect(input);

    assert.deepEqual(
        events.filter(item => item.event === "section-start")
            .map(item => item.sectionId),
        expected.filter(item => item.kind === "section").map(item => item.id)
    );

    assert.deepEqual(
        events.filter(item => item.event === "tool-start")
            .map(item => [item.toolId, item.sectionId]),
        expected.filter(item => item.kind === "tool")
            .map(item => [item.id, item.sectionId])
    );

    assert.deepEqual(
        events.filter(item => item.event === "tool-end")
            .map(item => item.toolId),
        expected.filter(item => item.kind === "tool").map(item => item.id)
    );
});