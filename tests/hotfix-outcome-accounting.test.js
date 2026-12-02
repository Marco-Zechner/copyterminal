const test = require("node:test");
const assert = require("node:assert/strict");

const { run } = require("../agent/hotfix/run");
const { createWorkerController } = require("../agent/hotfix/worker-controller");

const start = "@hotfix-" + "start";
const end = "@hotfix-" + "end";
const fence = "`".repeat(3);

function batch(...lines) {
    return [start, ...lines, end].join("\n");
}

function replace(oldContent, newContent) {
    return [
        '~~:replace path="agent-input" count=0 expected=1',
        fence, oldContent, fence, fence, newContent, fence
    ];
}

function capture(lines, { source = "old", stopOn, controller = new AbortController() } = {}) {
    const frames = [];

    const result = run({
        input: batch(...lines),
        agentSource: source,
        signal: controller.signal,
        onOutput(text, metadata) {
            frames.push({ text, metadata });

            if (stopOn?.(text, metadata)) {
                controller.abort(new Error("Cancelled by outcome test"));
            }
        }
    });

    return { result, frames };
}

function assertConsistent(result, frames, statuses, types) {
    const outcomes = result.outcomes;
    const endings = frames.filter(frame => frame.metadata.event === "tool-end")
        .map(frame => frame.metadata);

    assert.equal(outcomes.length, result.requestedToolCalls);
    assert.equal(outcomes.length, statuses.length);
    assert.equal(endings.length, outcomes.length);

    assert.deepEqual(outcomes.map(outcome => outcome.status), statuses);
    assert.deepEqual(outcomes.map(outcome => outcome.type), types);

    assert.equal(new Set(outcomes.map(outcome => outcome.toolId)).size, outcomes.length);

    for (const [index, outcome] of outcomes.entries()) {
        const event = endings[index];

        assert.equal(outcome.toolId, event.toolId);
        assert.equal(outcome.sectionId, event.sectionId);
        assert.equal(outcome.moduleIndex, event.moduleIndex);
        assert.equal(outcome.type, event.type);
        assert.equal(outcome.status, event.status);
        assert.equal(outcome.error, event.error);

        assert.ok(Number.isInteger(outcome.moduleIndex));
        assert.ok(outcome.moduleIndex >= 0);
    }

    assert.equal(result.stats.failedToolCalls, statuses.filter(status => status === "failed").length);
    assert.equal(result.stats.interruptedToolCalls, statuses.filter(status => status === "interrupted").length);
    assert.equal(result.stats.skippedToolCalls, statuses.filter(status => status === "skipped").length);

    assert.equal(result.stats.startedToolCalls + result.stats.skippedToolCalls, result.requestedToolCalls);
}

test("Successful Hotfix outcomes agree with lifecycle events", () => {
    const { result, frames } = capture([
        ...replace("old", "new"),
        '~~:section title="Inspect"',
        '~~:read path="agent-input"'
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");

    assertConsistent(result, frames, ["done", "done"], ["replace", "read"]);
});

test("Failed Hotfix outcomes retain failures and skipped tools", () => {
    const { result, frames } = capture([
        ...replace("old", "middle"),
        ...replace("missing", "new"),
        "~~:echo skipped"
    ]);

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);

    assertConsistent(result, frames, ["done", "failed", "skipped"], [
        "replace", "replace", "echo"
    ]);

    assert.ok(result.outcomes[1].error);
    assert.ok(result.outcomes[2].error);
});

test("Cancellation before dispatch retains every planned outcome", () => {
    const { result, frames } = capture([
        ...replace("old", "new"),
        "~~:echo skipped",
        '~~:section title="Later"',
        '~~:read path="agent-input"'
    ], {
        stopOn: (text, metadata) => metadata.event === "tool-start"
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);

    assertConsistent(result, frames, ["interrupted", "skipped", "skipped"], [
        "replace", "echo", "read"
    ]);

    assert.equal(result.stats.returnedToolCalls, 0);
    assert.equal(result.outcomes[0].sectionId, result.outcomes[1].sectionId);
    assert.notEqual(result.outcomes[1].sectionId, result.outcomes[2].sectionId);
});

test("Cancellation after a completed tool preserves its completed outcome", () => {
    const { result, frames } = capture([
        ...replace("old", "new"),
        "~~:echo skipped",
        '~~:section title="Later"',
        "~~:help"
    ], {
        stopOn: (text, metadata) =>
            metadata.event === "tool-end" && metadata.status === "done"
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);

    assertConsistent(result, frames, ["done", "skipped", "skipped"], [
        "replace", "echo", "help"
    ]);

    assert.equal(result.stats.returnedToolCalls, 1);
});

test("Cancellation before planning produces no fabricated outcomes", () => {
    const controller = new AbortController();

    controller.abort(new Error("Cancelled before planning"));

    const { result, frames } = capture(["~~:help"], { controller });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);

    assertConsistent(result, frames, [], []);
});

test("Parse failure produces no fabricated execution outcomes", () => {
    const { result, frames } = capture(["~~:exec forbidden"]);

    assert.equal(result.ok, false);

    assertConsistent(result, frames, [], []);
});

test("Real worker cancellation retains synthesized outcomes in the returned result", { timeout: 10000 }, async () => {
    const controller = createWorkerController();
    const frames = [];

    const result = await new Promise((resolve, reject) => {
        const accepted = controller.start({
            input: batch(
                ...replace("old", "new"),
                "~~:echo skipped",
                '~~:section title="Later"',
                "~~:help"
            ),
            agentSource: "old",
            onOutput(text, metadata) {
                frames.push({ text, metadata });

                if (metadata.event === "tool-start") controller.stop();
            },
            onExit: resolve
        });

        if (!accepted.ok) reject(new Error(accepted.error));
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
    assert.equal(controller.isActive(), false);

    assertConsistent(result, frames, ["interrupted", "skipped", "skipped"], [
        "replace", "echo", "help"
    ]);
});

test("Real worker deadline retains complete outcomes across later sections", { timeout: 10000 }, async () => {
    const controller = createWorkerController();
    const frames = [];

    const result = await new Promise((resolve, reject) => {
        const accepted = controller.start({
            input: batch(
                ...replace("old", "middle"),
                "~~:section timeout=300 error=skip-section",
                '~~:search path="agent-input" query="^(a+)+$" regex=true',
                "~~:echo skipped",
                '~~:section title="Later"',
                '~~:search path="agent-input" query="middle"'
            ),
            agentSource: "old\n" + "a".repeat(30000) + "!",
            onOutput(text, metadata) {
                frames.push({ text, metadata });
            },
            onExit: resolve
        });

        if (!accepted.ok) reject(new Error(accepted.error));
    });

    assert.equal(result.ok, false);
    assert.equal(result.timedOutSections, 1);
    assert.equal(result.proposedSource, undefined);
    assert.equal(controller.isActive(), false);

    assertConsistent(result, frames, ["done", "interrupted", "skipped", "done"], [
        "replace", "search", "echo", "search"
    ]);
});