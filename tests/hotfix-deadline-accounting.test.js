const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");

const { executeAsync } = require("../agent/hotfix/execute");
const { getTool } = require("../agent/hotfix/registry");
const { runAsync } = require("../agent/hotfix/run");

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

function invoke(request) {
    return getTool(request.type).run(request.args, request.snapshot, request.context);
}

function consumeRemainingTime(deadline) {
    const duration = Math.max(0, Math.ceil(deadline - performance.now())) + 10;
    const buffer = new Int32Array(new SharedArrayBuffer(4));

    Atomics.wait(buffer, 0, 0, duration);

    assert.ok(performance.now() >= deadline);
}

function assertExpired(result) {
    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(result.cancelled, false);
    assert.equal(result.timedOutSections, 1);
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
    assert.match(result.error, /deadline exceeded/i);
}

test("Final result processing cannot silently exceed the section deadline", async () => {
    let deadline;
    const events = [];

    const result = await executeAsync({
        input: batch("~~:section timeout=250", ...replace("old", "new")),
        agentSource: "old",
        onLifecycle(name, metadata) {
            events.push({ name, metadata });
        },
        onResult(result, outcome) {
            if (outcome.status === "done") {
                assert.equal(result.proposedSource, "new");
                consumeRemainingTime(deadline);
            }
        }
    }, async request => {
        deadline = request.deadline;
        return invoke(request);
    });

    assertExpired(result);

    assert.deepEqual(result.outcomes.map(outcome => outcome.status), ["done"]);

    assert.deepEqual(events.filter(event => event.name === "tool-end")
        .map(event => event.metadata.status), ["done"]);

    assert.equal(events.filter(event =>
        event.name === "section-failed" && event.metadata.timedOut
    ).length, 1);

    assert.equal(events.at(-1).name, "section-end");
    assert.equal(events.at(-1).metadata.status, "interrupted");
});

for (const policy of ["stop", "skip-section", "continue-next-tool"]) {
    test(`Result processing deadline respects error=${policy}`, async () => {
        let deadline;
        const dispatched = [];

        const result = await executeAsync({
            input: batch(
                `~~:section timeout=250 error=${policy}`,
                ...replace("old", "new"),
                "~~:echo expired-section",
                '~~:section title="Later"',
                '~~:search path="agent-input" query="new"'
            ),
            agentSource: "old",
            onResult(result, outcome) {
                if (outcome.type === "replace" && outcome.status === "done") {
                    consumeRemainingTime(deadline);
                }
            }
        }, async request => {
            dispatched.push(request.type);
            deadline = request.deadline;

            if (request.type === "search") {
                assert.equal(request.snapshot.source, "new");
            }

            return invoke(request);
        });

        assertExpired(result);

        assert.deepEqual(dispatched, policy === "stop"
            ? ["replace"] : ["replace", "search"]);

        assert.deepEqual(result.outcomes.map(outcome => outcome.status),
            policy === "stop"
                ? ["done", "skipped", "skipped"]
                : ["done", "skipped", "done"]);
    });
}

test("Invocation delivery exceeding the deadline prevents worker dispatch", async () => {
    const events = [];
    let dispatches = 0;

    const result = await executeAsync({
        input: batch("~~:section timeout=100", "~~:echo message"),
        agentSource: "old",
        onLifecycle(name, metadata) {
            events.push({ name, metadata });

            if (name === "tool-start") {
                consumeRemainingTime(performance.now() + 120);
            }
        }
    }, async request => {
        dispatches++;
        return invoke(request);
    });

    assertExpired(result);
    assert.equal(dispatches, 0);
    assert.deepEqual(result.outcomes.map(outcome => outcome.status), ["interrupted"]);

    assert.equal(events.filter(event => event.name === "tool-end").length, 1);
    assert.equal(events.at(-1).metadata.status, "interrupted");
});

test("Failed result processing still accounts for deadline expiration", async () => {
    let deadline;

    const result = await executeAsync({
        input: batch(
            "~~:section timeout=250 error=continue-next-tool",
            ...replace("missing", "new"),
            "~~:echo skipped"
        ),
        agentSource: "old",
        onResult(result, outcome) {
            if (outcome.status === "failed") {
                consumeRemainingTime(deadline);
            }
        }
    }, async request => {
        deadline = request.deadline;
        return invoke(request);
    });

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(result.timedOutSections, 1);
    assert.equal(result.proposedSource, undefined);

    assert.ok(result.errors.some(error => /deadline exceeded/i.test(error)));

    assert.deepEqual(result.outcomes.map(outcome => outcome.status),
        ["failed", "skipped"]);
});

test("Actual output delivery time is accounted for in the Hotfix lifecycle", async () => {
    let deadline;
    let delayed = false;
    const frames = [];

    const result = await runAsync({
        input: batch(
            "~~:section timeout=250",
            ...replace("old", "new")
        ),
        agentSource: "old",
        onOutput(text, metadata) {
            frames.push({ text, metadata });

            if (!delayed && metadata.event === "tool-end" && metadata.status === "done") {
                delayed = true;
                consumeRemainingTime(deadline);
            }
        }
    }, async request => {
        deadline = request.deadline;
        return invoke(request);
    });

    assertExpired(result);
    assert.equal(delayed, true);

    assert.equal(result.stats.startedToolCalls, 1);
    assert.equal(result.stats.returnedToolCalls, 1);
    assert.equal(result.stats.interruptedToolCalls, 0);

    const raw = frames.map(frame => frame.text).join("");

    assert.match(raw, /Section timeout/);
    assert.match(raw, /Sections timed out: 1/);
    assert.match(raw, /Working-copy changes discarded/);
    assert.doesNotMatch(raw, /proposal ready for revision-checked/);

    assert.equal(frames.filter(frame =>
        frame.metadata.event === "tool-end"
    ).length, 1);
});