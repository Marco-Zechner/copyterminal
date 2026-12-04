const test = require("node:test");
const assert = require("node:assert/strict");
const { run } = require("../agent/hotfix/run");

const start = "@hotfix-" + "start";
const end = "@hotfix-" + "end";
const fence = "`".repeat(3);

function replace(oldContent, newContent) {
    return [
        '~~:replace path="agent-input" count=0 expected=1',
        fence, oldContent, fence, fence, newContent, fence
    ];
}

function capture(agentSource, lines, options = {}) {
    const frames = [];

    const result = run({
        input: [start, ...lines, end].join("\n"),
        agentSource,
        ...options,
        onOutput(text, metadata) {
            frames.push({ text, metadata });
            options.onOutput?.(text, metadata);
        }
    });

    return {
        result, frames,
        raw: frames.filter(frame => !frame.metadata.event).map(frame => frame.text).join(""),
        processed: frames.filter(frame => !frame.metadata.event).map(frame => frame.metadata.processedText ?? "").join(""),
        events: frames.filter(frame => frame.metadata.event).map(frame => frame.metadata)
    };
}

test("Hotfix output clearly identifies virtual execution", () => {
    const { result, raw } = capture("original", ["~~:echo message"]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.code, 0);
    assert.match(raw, /Mode: Hotfix/);
    assert.match(raw, /Target: agent-input/);
    assert.match(raw, /Agent input is not executed/);
    assert.match(raw, /Agent document unchanged/);
    assert.match(raw, /END RUN/);
    assert.doesNotMatch(raw, /Root folder:|platform:|runtime:|runtime-version:|branch:/);
});

test("Successful Hotfix reports a proposal without claiming editor publication", () => {
    const { result, raw } = capture("old", replace("old", "new"));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
    assert.match(raw, /proposal ready for revision-checked editor publication/);
    assert.match(raw, /Original SHA-256:/);
    assert.match(raw, /Proposed SHA-256:/);
});

test("Lifecycle events use stable section and tool identities", () => {
    const { result, events } = capture("original", [
        "~~:echo first",
        '~~:section title="Second"',
        "~~:echo second"
    ]);

    assert.equal(result.ok, true, result.error);

    assert.deepEqual(events.map(event => event.event), [
        "section-start", "tool-start", "tool-end", "section-end",
        "section-start", "tool-start", "tool-end", "section-end"
    ]);

    const tools = events.filter(event => event.event === "tool-start");

    assert.deepEqual(tools.map(event => [event.sectionId, event.toolId]), [
        ["agent-section-0", "agent-tool-1"],
        ["agent-section-1", "agent-tool-2"]
    ]);
});

test("Tool output retains execution ownership", () => {
    const { frames } = capture("original", [
        "~~:echo first",
        "~~:echo second"
    ]);

    const first = frames.find(frame => frame.text === "first\r\n");
    const second = frames.find(frame => frame.text === "second\r\n");

    assert.ok(first);
    assert.ok(second);

    assert.deepEqual(first.metadata.outputOwner, {
        sectionId: "agent-section-0", toolId: "agent-tool-1"
    });

    assert.deepEqual(second.metadata.outputOwner, {
        sectionId: "agent-section-0", toolId: "agent-tool-2"
    });
});

test("Raw and Processed output share unmodified ordinary content", () => {
    const { raw, processed } = capture("original", ["~~:echo ordinary content"]);

    assert.equal(raw, processed);
});

test("Section line limits affect Processed but not Raw output", () => {
    const longLine = "x".repeat(200);

    const { result, raw, processed } = capture(longLine, [
        "~~:section maxLineLength=20",
        '~~:read path="agent-input"'
    ]);

    assert.equal(result.ok, true, result.error);
    assert.ok(raw.includes(longLine));
    assert.ok(!processed.includes(longLine));
});

test("Section compression uses the shared compression pipeline", () => {
    const source = ["first", "", "", "", "", "", "", "last"].join("\n");

    const { raw, processed } = capture(source, [
        "~~:section combineLines=true",
        '~~:read path="agent-input"'
    ]);

    assert.ok(raw.includes("first\r\n\r\n\r\n"));
    assert.match(processed, /\[BLANK_LINES count=/);
});

test("Output budgets cannot prevent successful document edits", () => {
    const { result, raw } = capture("old", [
        "~~:section maxOutputChars=0",
        ...replace("old", "new")
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
    assert.match(raw, /Limited output \(agent-section-1\)/);
    assert.match(raw, /proposal ready/);
});

test("Failed Hotfix explicitly reports discarded changes", () => {
    const { result, raw, events } = capture("old", [
        ...replace("old", "new"),
        ...replace("missing", "replacement"),
        "~~:echo skipped"
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.proposedSource, undefined);
    assert.match(raw, /Working-copy changes discarded/);

    assert.deepEqual(events.filter(event => event.event === "tool-end")
        .map(event => event.status), ["done", "failed", "skipped"]);

    assert.equal(result.stats.startedToolCalls, 2);
    assert.equal(result.stats.returnedToolCalls, 2);
    assert.equal(result.stats.failedToolCalls, 1);
    assert.equal(result.stats.skippedToolCalls, 1);
});

test("Continuation policy never turns a failed transaction into success", () => {
    const { result, events } = capture("old", [
        "~~:section error=continue-next-tool",
        ...replace("missing", "new"),
        ...replace("old", "updated")
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);
    assert.deepEqual(events.filter(event => event.event === "tool-end")
        .map(event => event.status), ["failed", "done"]);
});

test("Intermediate proposed sources are absent from output metadata", () => {
    const marker = "UNPUBLISHED_DOCUMENT_CONTENT_123456789";

    const { result, frames } = capture("old", [
        ...replace("old", marker),
        ...replace("missing", "new")
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);
    assert.ok(!JSON.stringify(frames).includes(marker));

    for (const frame of frames) {
        assert.equal(Object.hasOwn(frame.metadata, "proposedSource"), false);
    }
});

test("Invalid Hotfix input produces no tool execution events", () => {
    const { result, raw, events } = capture("original", [
        "~~:exec forbidden"
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.stats.startedToolCalls, 0);
    assert.equal(events.length, 0);
    assert.match(raw, /Hotfix failed/);
});

test("Cancellation closes an active tool and section without publication", () => {
    const controller = new AbortController();

    const { result, events } = capture("old", replace("old", "new"), {
        signal: controller.signal,
        onOutput(text, metadata) {
            if (metadata.event === "tool-start") {
                controller.abort(new Error("cancelled"));
            }
        }
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.signal, "stopped");
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.stats.interruptedToolCalls, 1);

    assert.deepEqual(events.map(event => event.event), [
        "section-start", "tool-start", "tool-end", "section-end"
    ]);

    assert.equal(events.at(-2).status, "interrupted");
    assert.equal(events.at(-1).status, "interrupted");
});

test("Cancellation after a tool finishes still discards its proposal", () => {
    const controller = new AbortController();

    const { result } = capture("old", replace("old", "new"), {
        signal: controller.signal,
        onOutput(text, metadata) {
            if (metadata.event === "tool-end") {
                controller.abort(new Error("cancelled before publication"));
            }
        }
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
});

test("Read-only Hotfix produces no applicable source", () => {
    const { result } = capture("original", [
        '~~:read path="agent-input"',
        '~~:search path="agent-input" query="original"',
        "~~:help"
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.stats.startedToolCalls, 3);
    assert.equal(result.stats.returnedToolCalls, 3);
});