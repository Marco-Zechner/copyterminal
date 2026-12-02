const test = require("node:test");
const assert = require("node:assert/strict");

const { run, runAsync } = require("../agent/hotfix/run");
const { getTool } = require("../agent/hotfix/registry");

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

function outputOptions(input, agentSource, frames, options = {}) {
    return {
        input, agentSource, ...options,
        onOutput(text, metadata) {
            frames.push({ text, metadata });
            options.onOutput?.(text, metadata);
        }
    };
}

function rawOutput(frames) {
    return frames.filter(frame => !frame.metadata.event)
        .map(frame => frame.text).join("");
}

function processedOutput(frames) {
    return frames.filter(frame => !frame.metadata.event)
        .map(frame => frame.metadata.processedText ?? "").join("");
}

function headers(frames) {
    return frames.filter(frame =>
        /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}\.\d{3} ~~:/.test(frame.text)
    );
}

function invoke(request) {
    return getTool(request.type).run(request.args, request.snapshot, request.context);
}

test("Invocation header is available before asynchronous tool dispatch completes", async () => {
    const frames = [];
    let dispatches = 0;

    const result = await runAsync(outputOptions(
        batch('~~:read path="agent-input"'),
        "original document", frames
    ), async request => {
        dispatches++;

        const calls = headers(frames);

        assert.equal(calls.length, 1);
        assert.match(calls[0].text, /~~:read path="agent-input"\r\n$/);

        assert.ok(!rawOutput(frames).includes("Content (start="));
        assert.ok(!frames.some(frame => frame.metadata.event === "tool-end"));

        await Promise.resolve();

        return invoke(request);
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(dispatches, 1);
    assert.equal(headers(frames).length, 1);

    assert.match(rawOutput(frames), /original document\r\n/);
});

test("Every supported tool emits exactly one owned invocation header", async () => {
    const frames = [];
    const seen = [];

    const input = batch(
        '~~:read path="agent-input" start=0 lines=1',
        '~~:search path="agent-input" query="old"',
        ...replace("old", "new"),
        '~~:overwrite-lines path="agent-input" start=0 endExclude=1',
        fence, "middle", fence,
        '~~:patch path="agent-input"',
        fence,
        "--- a/agent-input",
        "+++ b/agent-input",
        "@@ -1 +1 @@",
        "-middle",
        "+final",
        fence,
        "~~:echo message",
        "~~:help"
    );

    const result = await runAsync(outputOptions(
        input, "old\n", frames
    ), async request => {
        const calls = headers(frames);
        const current = calls.at(-1);

        seen.push(request.type);

        assert.equal(calls.length, seen.length);

        assert.ok(current.text.includes(`~~:${request.type}`));

        assert.deepEqual(current.metadata.outputOwner, {
            sectionId: request.sectionId,
            toolId: request.toolId
        });

        const currentIndex = frames.indexOf(current);

        const startIndex = frames.findIndex(frame =>
            frame.metadata.event === "tool-start" &&
            frame.metadata.toolId === request.toolId
        );

        assert.ok(startIndex >= 0);
        assert.ok(currentIndex > startIndex);

        assert.ok(!frames.some(frame =>
            frame.metadata.event === "tool-end" &&
            frame.metadata.toolId === request.toolId
        ));

        return invoke(request);
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "final\n");

    assert.deepEqual(seen, [
        "read", "search", "replace", "overwrite-lines", "patch", "echo", "help"
    ]);

    assert.equal(headers(frames).length, 7);
    assert.equal(result.stats.startedToolCalls, 7);
    assert.equal(result.stats.returnedToolCalls, 7);
});

test("Replacement payloads do not enter invocation output or public lifecycle metadata", async () => {
    const frames = [];

    const oldMarker = "PRIVATE_OLD_PAYLOAD_123456";
    const newMarker = "PRIVATE_NEW_PAYLOAD_654321";

    const result = await runAsync(outputOptions(
        batch(...replace(oldMarker, newMarker)),
        oldMarker, frames
    ), async request => {
        assert.equal(request.args.oldContent, oldMarker);
        assert.equal(request.args.newContent, newMarker);

        const call = headers(frames).at(-1);

        assert.ok(call);
        assert.match(call.text, /~~:replace path="agent-input"/);
        assert.ok(!call.text.includes(oldMarker));
        assert.ok(!call.text.includes(newMarker));

        return invoke(request);
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, newMarker);

    const events = frames.filter(frame => frame.metadata.event);

    assert.ok(!JSON.stringify(events).includes(oldMarker));
    assert.ok(!JSON.stringify(events).includes(newMarker));
    assert.equal(headers(frames).length, 1);
});

test("Invocation headers retain structural output behavior under line limits", () => {
    const frames = [];

    const result = run(outputOptions(
        batch(
            "~~:section maxLineLength=8",
            '~~:read path="agent-input" start=0 lines=1'
        ),
        "x".repeat(200), frames
    ));

    assert.equal(result.ok, true, result.error);

    const calls = headers(frames);

    assert.equal(calls.length, 1);
    assert.ok(rawOutput(frames).includes(calls[0].text));
    assert.ok(processedOutput(frames).includes(calls[0].text));

    assert.ok(rawOutput(frames).includes("x".repeat(200)));
    assert.ok(!processedOutput(frames).includes("x".repeat(200)));
});

test("Failed operations retain exactly one header and skipped operations have none", () => {
    const frames = [];

    const result = run(outputOptions(
        batch(
            '~~:read path="agent-input" start=-1',
            "~~:echo skipped-operation"
        ),
        "original", frames
    ));

    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);

    const calls = headers(frames);

    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /~~:read/);
    assert.doesNotMatch(rawOutput(frames), /~~:echo skipped-operation/);

    assert.deepEqual(
        frames.filter(frame => frame.metadata.event === "tool-end")
            .map(frame => frame.metadata.status),
        ["failed", "skipped"]
    );
});

test("Dispatch exceptions retain invocation ownership and a copyable diagnostic", async () => {
    const frames = [];

    const result = await runAsync(outputOptions(
        batch('~~:read path="agent-input"'),
        "original", frames
    ), async request => {
        assert.equal(headers(frames).length, 1);

        throw new Error("Simulated dispatch exception");
    });

    assert.equal(result.ok, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(headers(frames).length, 1);

    assert.match(rawOutput(frames), /Simulated dispatch exception/);

    const diagnostic = frames.find(frame =>
        frame.text.includes("[Hotfix tool error] Simulated dispatch exception")
    );

    assert.ok(diagnostic);

    assert.deepEqual(diagnostic.metadata.outputOwner, {
        sectionId: "agent-section-0",
        toolId: "agent-tool-1"
    });
});

test("Cancellation before dispatch retains the started invocation but publishes nothing", async () => {
    const frames = [];
    const controller = new AbortController();
    let dispatches = 0;

    const result = await runAsync(outputOptions(
        batch(...replace("old", "new"), "~~:echo skipped"),
        "old", frames, {
            signal: controller.signal,
            onOutput(text, metadata) {
                if (metadata.event === "tool-start") {
                    controller.abort(new Error("Cancelled before dispatch"));
                }
            }
        }
    ), async request => {
        dispatches++;
        return invoke(request);
    });

    assert.equal(dispatches, 0);
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
    assert.equal(headers(frames).length, 1);

    assert.deepEqual(
        frames.filter(frame => frame.metadata.event === "tool-end")
            .map(frame => frame.metadata.status),
        ["interrupted", "skipped"]
    );
});

test("Zero output budget retains invocation in Raw without affecting execution", () => {
    const frames = [];

    const result = run(outputOptions(
        batch("~~:section maxOutputChars=0", ...replace("old", "new")),
        "old", frames
    ));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");

    const calls = headers(frames);

    assert.equal(calls.length, 1);
    assert.ok(rawOutput(frames).includes(calls[0].text));
    assert.ok(!processedOutput(frames).includes(calls[0].text));

    assert.match(rawOutput(frames), /Limited output \(agent-section-1\)/);
});