const test = require("node:test");
const assert = require("node:assert/strict");

const service = require("../agent/hotfix");

const start = "@hotfix-" + "start";
const end = "@hotfix-" + "end";
const fence = "`".repeat(3);

function batch(...lines) {
    return [start, ...lines, end].join("\n");
}

function correction(oldContent, newContent) {
    return batch(
        '~~:replace path="agent-input" count=0 expected=1',
        fence, oldContent, fence, fence, newContent, fence
    );
}

function launch(input, agentSource) {
    const frames = [];
    let accepted;

    const completion = new Promise((resolve, reject) => {
        accepted = service.start({
            input, agentSource,
            onOutput(text, metadata) {
                frames.push({ text, metadata });
            },
            onExit(result) {
                resolve({ result, frames });
            }
        });

        if (!accepted.ok) reject(new Error(accepted.error));
    });

    return { completion, accepted };
}

test("Public Hotfix service exposes only its intended capabilities", () => {
    assert.deepEqual(Object.keys(service), [
        "parse", "extract", "start", "stop", "isActive"
    ]);

    assert.equal(Object.isFrozen(service), true);
    assert.equal(service.isActive(), false);
});

test("Public service validates and extracts Hotfix source", () => {
    const input = batch("~~:help");

    assert.equal(service.parse(input).ok, true);
    assert.equal(service.parse(batch("~~:exec forbidden")).ok, false);

    const original = [
        "@agent-" + "start",
        "~~:echo original",
        "@agent-" + "end",
        ""
    ].join("\n");

    const extracted = service.extract(original + input);

    assert.equal(extracted.ok, true, extracted.error);
    assert.equal(extracted.agentSource, original);
    assert.equal(extracted.hotfixSource, input);
});

test("Public Hotfix service executes an isolated correction", { timeout: 10000 }, async () => {
    const { completion, accepted } = launch(correction("old", "new"), "old");

    assert.equal(accepted.ok, true);
    assert.equal(service.isActive(), true);

    const { result, frames } = await completion;

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
    assert.equal(service.isActive(), false);

    const output = frames.map(frame => frame.text).join("");

    assert.match(output, /Mode: Hotfix/);
    assert.match(output, /proposal ready/);
    assert.doesNotMatch(output, /Root folder:|branch:|platform:|runtime:|runtime-version:/);
});

test("Public Hotfix service shares one execution lock", { timeout: 10000 }, async () => {
    const { completion } = launch(correction("old", "new"), "old");

    const duplicate = service.start({
        input: batch("~~:help"),
        agentSource: "other",
        onOutput() {},
        onExit() {}
    });

    assert.equal(duplicate.ok, false);

    await completion;

    assert.equal(service.isActive(), false);
});

test("Public Hotfix service cancellation discards proposals", { timeout: 10000 }, async () => {
    const { completion } = launch(correction("old", "new"), "old");

    assert.equal(service.stop().ok, true);

    const { result } = await completion;

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.proposedSource, undefined);
    assert.equal(service.isActive(), false);
});