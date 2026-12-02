const test = require("node:test");
const assert = require("node:assert/strict");

const { execute, executeAsync } = require("../agent/hotfix/execute");
const { getTool } = require("../agent/hotfix/registry");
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

function dispatch(request) {
    return getTool(request.type).run(request.args, request.snapshot, request.context);
}

async function deferredDispatch(request) {
    await new Promise(resolve => setImmediate(resolve));
    return dispatch(request);
}

function assertUnpublished(result) {
    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
    assert.equal(Object.hasOwn(result, "proposedHash"), false);
}

test("Synchronous and asynchronous execution share identical transaction results", async () => {
    const cases = [
        batch(...replace("old", "new")),
        batch(...replace("old", "new"), ...replace("missing", "replacement")),
        batch("~~:section error=continue-next-tool", ...replace("missing", "new"), ...replace("old", "new")),
        batch("~~:section error=skip-section", ...replace("missing", "new"), "~~:echo skipped", "~~:section", ...replace("old", "new")),
        batch('~~:read path="agent-input"'),
        batch("~~:exec forbidden"),
        batch()
    ];

    for (const input of cases) {
        const options = { input, agentSource: "old\r\nkeep" };

        assert.deepEqual(await executeAsync(options, deferredDispatch), execute(options));
    }
});

test("Async scheduler dispatches tools sequentially against the latest snapshot", async () => {
    const seen = [];
    let active = 0;

    const result = await executeAsync({
        input: batch(...replace("old", "middle"), ...replace("middle", "new")),
        agentSource: "old"
    }, async request => {
        active++;
        assert.equal(active, 1);

        try {
            seen.push(request.snapshot.source);
            assert.equal(Object.isFrozen(request.snapshot), true);

            await new Promise(resolve => setImmediate(resolve));

            return dispatch(request);
        } finally {
            active--;
        }
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
    assert.deepEqual(seen, ["old", "middle"]);
    assert.equal(active, 0);
});

test("Async dispatch receives stable execution identities and section settings", async () => {
    const seen = [];

    const result = await executeAsync({
        input: batch(
            "~~:echo first",
            '~~:section title="Second" timeout=5000 error=skip-section',
            "~~:echo second"
        ),
        agentSource: "original"
    }, async request => {
        seen.push({
            sectionId: request.sectionId,
            toolId: request.toolId,
            timeout: request.settings.timeout,
            error: request.settings.error
        });

        return dispatch(request);
    });

    assert.equal(result.ok, true, result.error);

    assert.deepEqual(seen, [
        { sectionId: "agent-section-0", toolId: "agent-tool-1", timeout: null, error: "stop" },
        { sectionId: "agent-section-1", toolId: "agent-tool-2", timeout: 5000, error: "skip-section" }
    ]);
});

test("Async dispatch rejection discards earlier successful changes", async () => {
    let calls = 0;

    const result = await executeAsync({
        input: batch(...replace("old", "new"), "~~:echo failure"),
        agentSource: "old"
    }, async request => {
        if (++calls === 2) throw new Error("Worker failed.");

        return dispatch(request);
    });

    assertUnpublished(result);
    assert.match(result.error, /Worker failed/);
    assert.deepEqual(result.outcomes.map(item => item.status), ["done", "failed"]);
});

test("Async dispatch rejection respects continuation without publication", async () => {
    const seen = [];

    const result = await executeAsync({
        input: batch(
            "~~:section error=continue-next-tool",
            ...replace("old", "middle"),
            "~~:echo failure",
            ...replace("middle", "new")
        ),
        agentSource: "old"
    }, async request => {
        seen.push(request.snapshot.source);

        if (request.type === "echo") throw new Error("Worker failed.");

        return dispatch(request);
    });

    assertUnpublished(result);
    assert.deepEqual(seen, ["old", "middle", "middle"]);
    assert.deepEqual(result.outcomes.map(item => item.status), ["done", "failed", "done"]);
});

test("Async cancellation while awaiting a tool prevents publication", async () => {
    const controller = new AbortController();
    let calls = 0;

    const result = await executeAsync({
        input: batch(...replace("old", "new"), "~~:echo skipped"),
        agentSource: "old",
        signal: controller.signal
    }, async request => {
        calls++;
        const proposal = dispatch(request);

        await new Promise(resolve => setImmediate(resolve));

        controller.abort(new Error("Stopped while awaiting tool."));

        return proposal;
    });

    assertUnpublished(result);
    assert.equal(result.cancelled, true);
    assert.equal(calls, 1);
});

test("Async scheduler independently rejects corrupted proposals", async () => {
    const result = await executeAsync({
        input: batch(...replace("old", "new")),
        agentSource: "old"
    }, async request => ({
        ...dispatch(request),
        proposedHash: createSnapshot("different").hash
    }));

    assertUnpublished(result);
    assert.match(result.error, /hash verification failed/);
});

test("Invalid Hotfix source never reaches asynchronous dispatch", async () => {
    let calls = 0;

    const result = await executeAsync({
        input: batch(...replace("old", "new"), "~~:exec forbidden"),
        agentSource: "old"
    }, async request => {
        calls++;
        return dispatch(request);
    });

    assertUnpublished(result);
    assert.equal(calls, 0);
});

test("Async execution preserves lifecycle callback ordering", async () => {
    const syncEvents = [];
    const asyncEvents = [];

    const options = {
        input: batch(
            ...replace("old", "new"),
            '~~:section title="Read"',
            '~~:read path="agent-input"'
        ),
        agentSource: "old"
    };

    const syncResult = execute({
        ...options,
        onLifecycle(name, details) { syncEvents.push({ name, details }); }
    });

    const asyncResult = await executeAsync({
        ...options,
        onLifecycle(name, details) { asyncEvents.push({ name, details }); }
    }, deferredDispatch);

    assert.deepEqual(asyncResult, syncResult);
    assert.deepEqual(asyncEvents, syncEvents);
});

test("Async execution supports an empty applicable document proposal", async () => {
    const result = await executeAsync({
        input: batch(...replace("old", "")),
        agentSource: "old"
    }, deferredDispatch);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(result.proposedSource, "");
});