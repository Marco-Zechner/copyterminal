const test = require("node:test");
const assert = require("node:assert/strict");

const { createWorkerController } = require("../agent/hotfix/worker-controller");
const { createSnapshot } = require("../agent/hotfix/document");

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

function launch(controller, agentSource, input, onOutput = () => {}) {
    const frames = [];
    let accepted;

    const completion = new Promise((resolve, reject) => {
        accepted = controller.start({
            input, agentSource,
            onOutput(text, metadata) {
                frames.push({ text, metadata });
                onOutput(text, metadata);
            },
            onExit(result) {
                resolve({ result, frames });
            }
        });

        if (!accepted.ok) reject(new Error(accepted.error));
    });

    return { completion, accepted };
}

test("Worker returns a verified final proposal and streams output", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old\r\nkeep", batch(
        ...replace("old", "new"),
        '~~:read path="agent-input"'
    ));

    assert.equal(controller.isActive(), true);

    const { result, frames } = await completion;

    assert.equal(controller.isActive(), false);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new\r\nkeep");
    assert.equal(result.proposedHash, createSnapshot("new\r\nkeep").hash);

    const raw = frames.map(frame => frame.text).join("");

    assert.match(raw, /Mode: Hotfix/);
    assert.match(raw, /new\r\nkeep\r\n/);
    assert.match(raw, /END RUN/);
});

test("Worker failures never return applicable proposals", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new"),
        ...replace("missing", "replacement")
    ));

    const { result } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
    assert.equal(controller.isActive(), false);
});

test("Worker rejects unsupported tools before execution", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new"),
        "~~:exec Get-ChildItem"
    ));

    const { result, frames } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);
    assert.ok(!frames.some(frame => frame.metadata.event === "tool-start"));
});

test("Worker controller rejects duplicate runs", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "original", batch("~~:help"));

    const duplicate = controller.start({
        input: batch("~~:help"),
        agentSource: "other",
        onOutput() {},
        onExit() {}
    });

    assert.equal(duplicate.ok, false);
    assert.match(duplicate.error, /already running/);

    await completion;

    assert.equal(controller.isActive(), false);
});

test("Stop before worker startup prevents publication", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new")
    ));

    assert.equal(controller.stop().ok, true);
    assert.equal(controller.isActive(), true);
    assert.equal(controller.stop().ok, true);

    const { result } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(controller.isActive(), false);
});

test("Stop interrupts expensive synchronous regex execution", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const source = "a".repeat(30000) + "!";

    let stopTimer;
    let observedStart = false;

    const { completion } = launch(controller, source, batch(
        '~~:search path="agent-input" query="^(a+)+$" regex=true',
        "~~:echo should-not-run"
    ), (text, metadata) => {
        if (metadata.event === "tool-start" && !observedStart) {
            observedStart = true;
            stopTimer = setTimeout(() => controller.stop(), 50);
        }
    });

    try {
        const { result, frames } = await completion;

        assert.equal(observedStart, true);
        assert.equal(result.ok, false);
        assert.equal(result.cancelled, true);
        assert.equal(result.proposedSource, undefined);

        const endings = frames.filter(frame => frame.metadata.event === "tool-end");

        assert.deepEqual(endings.map(frame => frame.metadata.status), [
            "interrupted", "skipped"
        ]);

        assert.equal(controller.isActive(), false);
    } finally {
        clearTimeout(stopTimer);
        if (controller.isActive()) controller.stop();
    }
});

test("Stopping after a successful tool still prevents final publication", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new")
    ), (text, metadata) => {
        if (metadata.event === "tool-end" && metadata.status === "done") {
            controller.stop();
        }
    });

    const { result } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
});

test("Worker output consumer failure prevents publication", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new")
    ), () => {
        throw new Error("Output consumer failed.");
    });

    const { result } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);
    assert.match(result.error, /Output consumer failed/);
    assert.equal(controller.isActive(), false);
});

test("A settled cancellation allows a new independent run", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const first = launch(controller, "old", batch(...replace("old", "new")));

    controller.stop();

    const cancelled = await first.completion;

    assert.equal(cancelled.result.cancelled, true);

    const second = launch(controller, "old", batch(...replace("old", "different")));
    const completed = await second.completion;

    assert.equal(completed.result.ok, true, completed.result.error);
    assert.equal(completed.result.proposedSource, "different");
});

test("Independent worker controllers do not share working copies", { timeout: 10000 }, async () => {
    const first = createWorkerController();
    const second = createWorkerController();

    const results = await Promise.all([
        launch(first, "old", batch(...replace("old", "first"))).completion,
        launch(second, "old", batch(...replace("old", "second"))).completion
    ]);

    assert.equal(results[0].result.proposedSource, "first");
    assert.equal(results[1].result.proposedSource, "second");
});

test("Worker controller validates input and handlers", () => {
    const controller = createWorkerController();

    assert.equal(controller.start({}).ok, false);

    assert.equal(controller.start({
        input: batch("~~:help"),
        agentSource: "original"
    }).ok, false);

    assert.equal(controller.stop().ok, false);
    assert.equal(controller.isActive(), false);
});

test("Worker cancellation before startup retains the lifecycle result", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new")
    ));

    assert.equal(controller.stop().ok, true);

    const { result, frames } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.code, null);
    assert.equal(result.signal, "stopped");
    assert.equal(result.requestedToolCalls, 0);
    assert.equal(result.timedOutSections, 0);

    assert.deepEqual(result.outcomes, []);
    assert.deepEqual(result.errors, []);

    assert.equal(result.stats.startedToolCalls, 0);
    assert.equal(result.stats.returnedToolCalls, 0);
    assert.equal(result.stats.interruptedToolCalls, 0);

    const raw = frames.map(frame => frame.text).join("");

    assert.equal((raw.match(/Working-copy changes discarded/g) ?? []).length, 1);
    assert.equal((raw.match(/========== END RUN ==========/g) ?? []).length, 1);
    assert.doesNotMatch(raw, /\[Hotfix interrupted\]/);

    assert.equal(controller.isActive(), false);
});

test("Worker cancellation during a started operation retains interruption statistics", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new"),
        "~~:echo skipped"
    ), (text, metadata) => {
        if (metadata.event === "tool-start") controller.stop();
    });

    const { result, frames } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.requestedToolCalls, 2);
    assert.equal(result.timedOutSections, 0);

    assert.equal(result.stats.startedToolCalls, 1);
    assert.equal(result.stats.returnedToolCalls, 0);
    assert.equal(result.stats.interruptedToolCalls, 1);
    assert.equal(result.stats.skippedToolCalls, 1);
    assert.equal(result.stats.failedToolCalls, 0);

    assert.deepEqual(
        frames.filter(frame => frame.metadata.event === "tool-end")
            .map(frame => frame.metadata.status),
        ["interrupted", "skipped"]
    );

    const raw = frames.map(frame => frame.text).join("");

    assert.equal((raw.match(/Working-copy changes discarded/g) ?? []).length, 1);
    assert.doesNotMatch(raw, /\[Hotfix interrupted\]/);
});

test("Cancellation after lifecycle footer revokes proposal but retains completed outcomes", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("old", "new")
    ), (text, metadata) => {
        if (!metadata.event && text.includes("========== END RUN ==========")) {
            controller.stop();
        }
    });

    const { result, frames } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.changed, false);
    assert.equal(result.code, null);
    assert.equal(result.signal, "stopped");
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
    assert.equal(Object.hasOwn(result, "proposedHash"), false);

    assert.equal(result.originalHash, createSnapshot("old").hash);
    assert.equal(result.requestedToolCalls, 1);
    assert.equal(result.timedOutSections, 0);
    assert.deepEqual(result.outcomes.map(outcome => outcome.status), ["done"]);

    assert.equal(result.stats.startedToolCalls, 1);
    assert.equal(result.stats.returnedToolCalls, 1);
    assert.equal(result.stats.interruptedToolCalls, 0);

    const raw = frames.map(frame => frame.text).join("");

    assert.match(raw, /Hotfix stopped before publication/);
    assert.doesNotMatch(raw, /\[Hotfix interrupted\]/);
    assert.equal(controller.isActive(), false);
});

test("Cancellation after a failed lifecycle preserves tool failure accounting", { timeout: 10000 }, async () => {
    const controller = createWorkerController();

    const { completion } = launch(controller, "old", batch(
        ...replace("missing", "new"),
        "~~:echo skipped"
    ), (text, metadata) => {
        if (!metadata.event && text.includes("========== END RUN ==========")) {
            controller.stop();
        }
    });

    const { result, frames } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.requestedToolCalls, 2);

    assert.equal(result.stats.startedToolCalls, 1);
    assert.equal(result.stats.returnedToolCalls, 1);
    assert.equal(result.stats.failedToolCalls, 1);
    assert.equal(result.stats.skippedToolCalls, 1);

    assert.deepEqual(result.outcomes.map(outcome => outcome.status),
        ["failed", "skipped"]);

    assert.ok(result.errors.length >= 2);

    const raw = frames.map(frame => frame.text).join("");

    assert.match(raw, /Hotfix stopped before publication/);
    assert.doesNotMatch(raw, /\[Hotfix interrupted\]/);
    assert.equal(controller.isActive(), false);
});