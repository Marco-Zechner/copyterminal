const test = require("node:test");
const assert = require("node:assert/strict");

const { execute } = require("../agent/hotfix/execute");
const { createSnapshot } = require("../agent/hotfix/document");
const { toolNames, getTool } = require("../agent/hotfix/registry");

const start = "@hotfix-" + "start";
const end = "@hotfix-" + "end";
const fence = "`".repeat(3);

function batch(...lines) {
    return [start, ...lines, end].join("\n");
}

function replace(oldContent, newContent, options = "count=0 expected=1") {
    return [
        `~~:replace path="agent-input" ${options}`,
        fence, oldContent, fence,
        fence, newContent, fence
    ];
}

function run(agentSource, lines, options = {}) {
    return execute({ input: batch(...lines), agentSource, ...options });
}

function assertUnpublished(result) {
    assert.equal(result.ok, false);
    assert.equal(result.changed, false);
    assert.equal(Object.hasOwn(result, "proposedSource"), false);
    assert.equal(Object.hasOwn(result, "proposedHash"), false);
}

test("Execution registry exposes exactly the restricted tools", () => {
    assert.deepEqual(toolNames, [
        "read", "search", "replace", "overwrite-lines", "patch", "echo", "help"
    ]);

    for (const name of ["exec", "git", "pwsh", "bash", "write", "delete", "copy-file", "__proto__"]) {
        assert.throws(() => getTool(name), /Unsupported Hotfix tool/);
    }
});

test("Successful Hotfix returns one final document proposal", () => {
    const original = "old\r\nkeep\nsecond";
    const result = run(original, [
        ...replace("old", "new"),
        ...replace("second", "updated")
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(result.proposedSource, "new\r\nkeep\nupdated");
    assert.equal(result.originalHash, createSnapshot(original).hash);
    assert.equal(result.proposedHash, createSnapshot(result.proposedSource).hash);
    assert.equal(result.requestedToolCalls, 2);
    assert.deepEqual(result.outcomes.map(item => item.status), ["done", "done"]);
});

test("Reads and searches observe preceding working-copy edits", () => {
    const outputs = [];

    const result = run("old\nkeep", [
        ...replace("old", "new"),
        '~~:read path="agent-input"',
        '~~:search path="agent-input" query="new"'
    ], {
        onResult(toolResult, outcome) {
            outputs.push({ type: outcome.type, output: toolResult.output });
        }
    });

    assert.equal(result.ok, true, result.error);
    assert.match(outputs[1].output, /new\r\nkeep\r\n/);
    assert.match(outputs[2].output, /Matches displayed: 1/);
    assert.equal(result.proposedSource, "new\nkeep");
});

test("Subsequent hash guards use the updated working copy", () => {
    const hash = createSnapshot("middle").hash;

    const result = run("old", [
        ...replace("old", "middle"),
        ...replace("middle", "new", `count=0 expected=1 expectedHash=${hash}`)
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
});

test("Stale original hash after an earlier edit rejects the entire Hotfix", () => {
    const hash = createSnapshot("old").hash;

    const result = run("old", [
        ...replace("old", "middle"),
        ...replace("middle", "new", `count=0 expected=1 expectedHash=${hash}`)
    ]);

    assertUnpublished(result);
    assert.match(result.error, /hash mismatch/i);
});

test("A failed later tool discards every preceding successful edit", () => {
    const result = run("old", [
        ...replace("old", "new"),
        ...replace("missing", "replacement")
    ]);

    assertUnpublished(result);
    assert.deepEqual(result.outcomes.map(item => item.status), ["done", "failed"]);
});

test("Default stop policy skips all subsequent tools and sections", () => {
    const result = run("old", [
        ...replace("missing", "new"),
        "~~:echo skipped",
        '~~:section title="Later"',
        ...replace("old", "new")
    ]);

    assertUnpublished(result);
    assert.deepEqual(result.outcomes.map(item => item.status), ["failed", "skipped", "skipped"]);
});

test("Continue-next-tool allows diagnostics but never partial publication", () => {
    const outputs = [];

    const result = run("old", [
        '~~:section error=continue-next-tool',
        ...replace("old", "middle"),
        ...replace("missing", "new"),
        ...replace("middle", "final"),
        '~~:read path="agent-input"'
    ], {
        onResult(toolResult) {
            outputs.push(toolResult.output);
        }
    });

    assertUnpublished(result);
    assert.deepEqual(result.outcomes.map(item => item.status), [
        "done", "failed", "done", "done"
    ]);
    assert.match(outputs[3], /final\r\n/);
    assert.equal(result.errors.length, 1);
});

test("Skip-section continues with later sections without publication", () => {
    const result = run("old", [
        '~~:section title="First" error=skip-section',
        ...replace("old", "middle"),
        ...replace("missing", "new"),
        "~~:echo skipped",
        '~~:section title="Second"',
        ...replace("middle", "final")
    ]);

    assertUnpublished(result);
    assert.deepEqual(result.outcomes.map(item => item.status), [
        "done", "failed", "skipped", "done"
    ]);
});

test("Dry-run changes are not visible to subsequent tools", () => {
    const outputs = [];

    const result = run("old", [
        ...replace("old", "new", "count=0 expected=1 dryRun=true"),
        '~~:read path="agent-input"'
    ], {
        onResult(toolResult) {
            outputs.push(toolResult.output);
        }
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.proposedHash, createSnapshot("old").hash);
    assert.match(outputs[1], /old\r\n/);
});

test("Read-only Hotfix succeeds without a publication proposal", () => {
    const result = run("original", [
        '~~:read path="agent-input"',
        "~~:echo inspected",
        "~~:help"
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
});

test("Edits that cancel each other produce no final document change", () => {
    const result = run("old", [
        ...replace("old", "new"),
        ...replace("new", "old")
    ]);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.originalHash, result.proposedHash);
});

test("Complete document deletion remains an explicit valid proposal", () => {
    const result = run("old", replace("old", ""));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(result.proposedSource, "");
});

test("Invalidated Agent source can be repaired without being executed", () => {
    const marker = "@" + "~~:invalid";
    const original = "malformed Agent input\n" + marker;

    const result = run(original, replace(marker, ""));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "malformed Agent input\n");
});

test("Unsupported tools anywhere in a Hotfix prevent all tool execution", () => {
    let calls = 0;

    const result = run("old", [
        ...replace("old", "new"),
        "~~:exec Get-ChildItem"
    ], {
        onResult() { calls++; }
    });

    assertUnpublished(result);
    assert.equal(calls, 0);
    assert.equal(result.outcomes.length, 0);
    assert.equal(result.diagnostic.ok, false);
});

test("Unsupported targets prevent all tool execution", () => {
    let calls = 0;

    const result = run("old", [
        ...replace("old", "new"),
        '~~:read path="C:/example.txt"'
    ], {
        onResult() { calls++; }
    });

    assertUnpublished(result);
    assert.equal(calls, 0);
});

test("Cancellation before execution returns no proposal", () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    const result = run("old", replace("old", "new"), {
        signal: controller.signal
    });

    assertUnpublished(result);
    assert.equal(result.cancelled, true);
    assert.equal(result.outcomes.length, 0);
});

test("Cancellation after a successful tool prevents final publication", () => {
    const controller = new AbortController();

    const result = run("old", [
        ...replace("old", "new"),
        '~~:read path="agent-input"'
    ], {
        signal: controller.signal,
        onResult() {
            controller.abort(new Error("cancelled"));
        }
    });

    assertUnpublished(result);
    assert.equal(result.cancelled, true);
    assert.equal(result.outcomes.length, 1);
});

test("Cancellation after the final tool still prevents publication", () => {
    const controller = new AbortController();

    const result = run("old", replace("old", "new"), {
        signal: controller.signal,
        onResult() {
            controller.abort(new Error("cancelled at publication boundary"));
        }
    });

    assertUnpublished(result);
    assert.equal(result.cancelled, true);
});

test("A failing output consumer prevents final publication", () => {
    const result = run("old", replace("old", "new"), {
        onResult() {
            throw new Error("output consumer failed");
        }
    });

    assertUnpublished(result);
    assert.match(result.error, /output consumer failed/);
});

test("External cancellation checkpoints prevent publication", () => {
    const result = run("old", replace("old", "new"), {
        checkpoint() {
            throw new Error("external checkpoint failed");
        }
    });

    assertUnpublished(result);
    assert.match(result.error, /external checkpoint failed/);
});

test("Execution identities remain consistent across sections", () => {
    const result = run("original", [
        "~~:echo first",
        '~~:section title="Second"',
        "~~:echo second"
    ]);

    assert.equal(result.ok, true, result.error);

    assert.deepEqual(result.outcomes.map(item => [item.sectionId, item.toolId]), [
        ["agent-section-0", "agent-tool-1"],
        ["agent-section-1", "agent-tool-2"]
    ]);
});

test("Empty Hotfix is a successful no-op", () => {
    const result = run("original", []);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.requestedToolCalls, 0);
});

test("Independent Hotfix executions share no working-copy state", () => {
    const first = run("old", replace("old", "new"));
    const second = run("old", replace("old", "different"));

    assert.equal(first.proposedSource, "new");
    assert.equal(second.proposedSource, "different");
    assert.equal(first.originalHash, second.originalHash);
});