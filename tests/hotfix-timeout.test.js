const test = require("node:test");
const assert = require("node:assert/strict");

const { executeAsync } = require("../agent/hotfix/execute");
const { getTool } = require("../agent/hotfix/registry");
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

function launch(agentSource, lines, onOutput = () => {}) {
    const controller = createWorkerController();
    const frames = [];

    const completion = new Promise((resolve, reject) => {
        const accepted = controller.start({
            input: batch(...lines),
            agentSource,
            onOutput(text, metadata) {
                frames.push({ text, metadata });
                onOutput(text, metadata, controller);
            },
            onExit(result) { resolve({ result, frames, controller }); }
        });

        if (!accepted.ok) reject(new Error(accepted.error));
    });

    return { completion, controller };
}

function assertInterruptedInvocation(frames, toolId) {
    const matches = frames.filter(frame =>
        /^\d{4}\.\d{2}\.\d{2} .* ~~:search /.test(frame.text) &&
        frame.metadata.outputOwner?.toolId === toolId
    );

    assert.equal(matches.length, 1,
        "Interrupted search must retain exactly one invocation header");

    const header = matches[0];

    assert.ok(header.text.includes('path="agent-input"'));
    assert.ok(header.text.includes('query="^(a+)+$"'));

    const startIndex = frames.findIndex(frame =>
        frame.metadata.event === "tool-start" &&
        frame.metadata.toolId === toolId
    );

    const endIndex = frames.findIndex(frame =>
        frame.metadata.event === "tool-end" &&
        frame.metadata.toolId === toolId
    );

    assert.ok(startIndex >= 0);
    assert.ok(frames.indexOf(header) > startIndex);
    assert.ok(endIndex > frames.indexOf(header));
    assert.equal(frames[endIndex].metadata.status, "interrupted");
}

function assertUnpublished(result) {
    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
}

test("All tools in a section share one cumulative deadline", async () => {
    const deadlines = [];

    const result = await executeAsync({
        input: batch(
            "~~:section timeout=5000",
            "~~:echo one",
            "~~:echo two",
            "~~:section timeout=10000",
            "~~:echo three"
        ),
        agentSource: "original"
    }, async request => {
        deadlines.push(request.deadline);
        return getTool(request.type).run(request.args, request.snapshot, request.context);
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(deadlines[0], deadlines[1]);
    assert.ok(deadlines[2] > deadlines[1]);
});

test("A result arriving after the section deadline is rejected", async () => {
    const result = await executeAsync({
        input: batch("~~:section timeout=20", ...replace("old", "new")),
        agentSource: "old"
    }, async request => {
        const proposal = getTool(request.type).run(request.args, request.snapshot, {
            validCodeBlock: request.context.validCodeBlock
        });

        await new Promise(resolve => setTimeout(resolve, 60));

        return proposal;
    });

    assertUnpublished(result);
    assert.equal(result.timedOutSections, 1);
    assert.equal(result.outcomes[0]?.status, "interrupted");
});

for (const policy of ["stop", "skip-section", "continue-next-tool"]) {
    test(`Hard section timeout respects error=${policy}`, { timeout: 10000 }, async () => {
        const source = "old\n" + "a".repeat(30000) + "!";

        const { completion, controller } = launch(source, [
            ...replace("old", "middle"),
            `~~:section timeout=300 error=${policy}`,
            '~~:search path="agent-input" query="^(a+)+$" regex=true',
            "~~:echo expired-section",
            '~~:section title="Later"',
            '~~:search path="agent-input" query="middle"',
            "~~:echo later-section"
        ]);

        try {
            const { result, frames } = await completion;

            assertUnpublished(result);
            assert.equal(result.timedOutSections, 1);
            assert.equal(controller.isActive(), false);

            const raw = frames.map(frame => frame.text).join("");
            const endings = frames.filter(frame => frame.metadata.event === "tool-end");

            assert.match(raw, /Section timeout/);
            assert.match(raw, /Working-copy changes discarded/);

            assertInterruptedInvocation(frames, "agent-tool-2");

            const expected = policy === "stop"
                ? ["done", "interrupted", "skipped", "skipped", "skipped"]
                : ["done", "interrupted", "skipped", "done", "done"];

            assert.deepEqual(endings.map(frame => frame.metadata.status), expected);

            if (policy !== "stop") {
                assert.match(raw, /Matches displayed: 1/);
                assert.match(raw, /later-section\r\n/);
            }
        } finally {
            if (controller.isActive()) controller.stop();
        }
    });
}

test("Deadline checks do not reset after successful tools", async () => {
    const result = await executeAsync({
        input: batch(
            "~~:section timeout=150 error=continue-next-tool",
            ...replace("old", "middle"),
            ...replace("middle", "new"),
            "~~:echo skipped"
        ),
        agentSource: "old"
    }, async request => {
        const proposal = getTool(request.type).run(request.args, request.snapshot, {
            validCodeBlock: request.context.validCodeBlock
        });

        await new Promise(resolve => setTimeout(resolve, 100));

        return proposal;
    });

    assertUnpublished(result);
    assert.equal(result.timedOutSections, 1);
    assert.deepEqual(result.outcomes.map(item => item.status), [
        "done", "interrupted", "skipped"
    ]);
});

test("Unlimited sections still allow ordinary worker execution", { timeout: 10000 }, async () => {
    const { completion } = launch("old", [
        ...replace("old", "middle"),
        ...replace("middle", "new")
    ]);

    const { result } = await completion;

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
    assert.equal(result.timedOutSections, 0);
});

test("User cancellation remains distinct from deadline expiry", { timeout: 10000 }, async () => {
    let timer;

    const { completion, controller } = launch("a".repeat(30000) + "!", [
        "~~:section timeout=5000 error=continue-next-tool",
        '~~:search path="agent-input" query="^(a+)+$" regex=true',
        "~~:echo skipped"
    ], (text, metadata, activeController) => {
        if (metadata.event === "tool-start") {
            timer = setTimeout(() => activeController.stop(), 50);
        }
    });

    try {
        const { result, frames } = await completion;

        assertUnpublished(result);
        assert.equal(result.cancelled, true);
        assert.equal(result.signal, "stopped");

        assertInterruptedInvocation(frames, "agent-tool-1");

        const endings = frames.filter(frame => frame.metadata.event === "tool-end");

        assert.deepEqual(endings.map(frame => frame.metadata.status), [
            "interrupted", "skipped"
        ]);
    } finally {
        clearTimeout(timer);
        if (controller.isActive()) controller.stop();
    }
});