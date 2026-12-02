const test = require("node:test");
const assert = require("node:assert/strict");

const { createSnapshot } = require("../agent/hotfix/document");
const { validateToolResult } = require("../agent/tools/tool-result");

const overwrite = require("../agent/hotfix/overwrite-lines");
const patch = require("../agent/hotfix/patch");
const echo = require("../agent/hotfix/echo");
const help = require("../agent/hotfix/help");

function run(tool, source, args = {}, context = {}) {
    const snapshot = createSnapshot(source);
    const result = validateToolResult(tool.run(
        { path: "agent-input", ...args }, snapshot,
        { validCodeBlock: true, ...context }
    ));

    assert.equal(snapshot.source, source);

    return result;
}

test("Overwrite-lines preserves unrelated mixed line endings", () => {
    const result = run(overwrite, "A\r\nold\nC\rD", {
        start: "1", endExclude: "2", content: "new"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nnew\r\nC\rD");
});

test("Overwrite-lines supports guarded original ranges", () => {
    const source = "A\r\nB\nC\rD";

    const result = run(overwrite, source, {
        start: "1", endExclude: "3",
        expectedRange: "true", expectedContent: "B\r\nC",
        content: "replacement",
        expectedHash: createSnapshot(source).hash
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nreplacement\r\nD");
});

test("Overwrite-lines rejects original range mismatches", () => {
    const result = run(overwrite, "A\nB", {
        start: "1", endExclude: "2",
        expectedRange: "true", expectedContent: "incorrect",
        content: "C"
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /range mismatch/i);
    assert.equal(result.proposedSource, undefined);
});

test("Overwrite-lines rejects stale hashes", () => {
    const result = run(overwrite, "A\nB", {
        start: "1", endExclude: "2", content: "C",
        expectedHash: createSnapshot("other").hash
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /hash mismatch/i);
});

test("Overwrite-lines supports startsWith guards", () => {
    const args = { start: "1", endExclude: "2", content: "replacement" };

    const accepted = run(overwrite, "A\nold value", {
        ...args, startsWith: "old"
    });

    assert.equal(accepted.ok, true, accepted.error);

    const rejected = run(overwrite, "A\nold value", {
        ...args, startsWith: "new"
    });

    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /startsWith check failed/);
});

test("Overwrite-lines supports insertion before existing lines", () => {
    const result = run(overwrite, "A\r\nB\nC", {
        start: "1", endExclude: "1", content: "inserted"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\ninserted\r\nB\nC");
});

test("Overwrite-lines supports insertion at the end", () => {
    const result = run(overwrite, "A\r\nB", {
        start: "2", endExclude: "2", content: "C"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nB\r\nC");
});

test("Overwrite-lines supports insertion into an empty document", () => {
    const result = run(overwrite, "", {
        start: "0", endExclude: "0", content: "A\nB"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\nB");
});

test("Overwrite-lines preserves final-newline convention", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
        for (const finalNewline of [true, false]) {
            const source = `A${ending}B${finalNewline ? ending : ""}`;

            const result = run(overwrite, source, {
                start: "1", endExclude: "2", content: "C"
            });

            assert.equal(result.ok, true, result.error);
            assert.equal(result.proposedSource, `A${ending}C${finalNewline ? ending : ""}`);
        }
    }
});

test("Overwrite-lines supports deleting the final logical line", () => {
    const result = run(overwrite, "A\r\nB", {
        start: "1", endExclude: "2", content: ""
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A");
});

test("Overwrite-lines supports complete document deletion", () => {
    const result = run(overwrite, "A\r\nB\n", {
        start: "0", endExclude: "2", content: ""
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "");
});

test("Overwrite-lines rejects invalid ranges", () => {
    for (const args of [
        { endExclude: "1" },
        { start: "0" },
        { start: "", endExclude: "1" },
        { start: "-1", endExclude: "1" },
        { start: "2", endExclude: "1" },
        { start: "0", endExclude: "4" },
        { start: "1.5", endExclude: "2" }
    ]) {
        const result = run(overwrite, "A\nB", { ...args, content: "C" });
        assert.equal(result.ok, false, JSON.stringify(args));
    }
});

test("Overwrite-lines rejects unguarded expected content", () => {
    const result = run(overwrite, "A\nB", {
        start: "0", endExclude: "1",
        expectedContent: "A", content: "C"
    });

    assert.equal(result.ok, false);
});

test("Overwrite-lines rejects implicit final-newline changes", () => {
    const result = run(overwrite, "A\nB", {
        start: "1", endExclude: "2", content: "C\n"
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /final newline/i);
});

test("Overwrite-lines rejects accidental newline merging", () => {
    const result = run(overwrite, "A\rX\n", {
        start: "1", endExclude: "1", content: "\n"
    });

    // Newly inserted lines follow the established CR convention.
    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\r\rX\n");
});

test("Patch preserves unchanged context inside mixed-ending hunks", () => {
    const source = "A\r\ncontext\nold\rkeep\r\nZ";

    const result = run(patch, source, {
        content: [
            "@@ -2,3 +2,3 @@",
            " context",
            "-old",
            "+new",
            " keep"
        ].join("\n")
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\ncontext\nnew\r\nkeep\r\nZ");
});

test("Patch supports multiple nonoverlapping hunks", () => {
    const result = run(patch, "old\r\nkeep\nold\rkeep", {
        content: [
            "@@ -1 +1 @@", "-old", "+new",
            "@@ -3 +3 @@", "-old", "+new"
        ].join("\n")
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new\r\nkeep\nnew\r\nkeep");
});

test("Patch supports line insertion and deletion", () => {
    const source = "A\r\nB\nC";

    const result = run(patch, source, {
        content: [
            "@@ -1,3 +1,3 @@",
            " A",
            "-B",
            "+X",
            "+Y",
            "-C"
        ].join("\n")
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nX\r\nY");
});

test("Patch validates every hunk before proposing a document", () => {
    const result = run(patch, "old\nkeep\nold", {
        content: [
            "@@ -1 +1 @@", "-old", "+new",
            "@@ -3 +3 @@", "-incorrect", "+new"
        ].join("\n")
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /mismatch/i);
    assert.equal(result.proposedSource, undefined);
});

test("Patch rejects stale document hashes", () => {
    const result = run(patch, "old", {
        content: "@@ -1 +1 @@\n-old\n+new",
        expectedHash: createSnapshot("different").hash
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /hash mismatch/i);
});

test("Patch dry runs cannot publish their proposed source", () => {
    const result = run(patch, "old\r\nkeep", {
        content: "@@ -1 +1 @@\n-old\n+new",
        dryRun: "true"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.dryRun, true);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.proposedHash, createSnapshot("new\r\nkeep").hash);
});

test("Patch requires an explicitly valid payload fence", () => {
    const result = run(patch, "old", {
        content: "@@ -1 +1 @@\n-old\n+new"
    }, { validCodeBlock: false });

    assert.equal(result.ok, false);
    assert.match(result.error, /code block/i);
});

test("Patch rejects creation and deletion headers", () => {
    for (const headers of [
        "--- /dev/null\n+++ agent-input",
        "--- agent-input\n+++ /dev/null"
    ]) {
        const result = run(patch, "old", {
            content: `${headers}\n@@ -1 +1 @@\n-old\n+new`
        });

        assert.equal(result.ok, false);
        assert.equal(result.proposedSource, undefined);
    }
});

test("Patch headers cannot redirect a document edit to a file", () => {
    const result = run(patch, "old", {
        content: "--- C:/example.txt\n+++ C:/example.txt\n@@ -1 +1 @@\n-old\n+new"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new");
});

test("Patch and overwrite-lines independently enforce virtual targets", () => {
    for (const tool of [patch, overwrite]) {
        for (const path of [".", "", "C:/file.txt", "../agent-input"]) {
            const result = run(tool, "original", { path });

            assert.equal(result.ok, false);
            assert.match(result.error, /Filesystem paths are forbidden/);
        }
    }
});

test("Patch and overwrite-lines reject unsupported arguments", () => {
    for (const tool of [patch, overwrite]) {
        const result = run(tool, "original", { unexpected: "true" });

        assert.equal(result.ok, false);
        assert.match(result.error, /Unsupported argument/);
    }
});

test("Hotfix echo returns literal text without proposing document changes", () => {
    const result = validateToolResult(echo.run(
        '"Get-ChildItem"', createSnapshot("original")
    ));

    assert.equal(result.ok, true, result.error);
    assert.ok(result.output.endsWith("Get-ChildItem\r\n"));
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix Help lists exactly its seven supported tools", () => {
    const result = validateToolResult(help.run({}, createSnapshot("original")));

    assert.equal(result.ok, true, result.error);
    assert.match(result.output,
        /Available Hotfix tools: read, search, replace, overwrite-lines, patch, echo, help\r\n/
    );
    assert.doesNotMatch(result.output, /Available tools:.*exec/);
});

test("Hotfix Help resolves every supported tool name", () => {
    for (const tool of ["read", "search", "replace", "overwrite-lines", "patch", "echo", "help"]) {
        const result = validateToolResult(help.run({ tool }, createSnapshot("original")));

        assert.equal(result.ok, true, result.error);
        assert.equal(result.proposedSource, undefined);
        assert.ok(result.output.includes(`~~:${tool}`));
    }
});

test("Hotfix Help rejects arbitrary paths and unsupported tools", () => {
    for (const tool of ["exec", "git", "write", "copy-file", "../read/help.md", "C:/file.txt", "READ", "__proto__"]) {
        const result = validateToolResult(help.run({ tool }, createSnapshot("")));

        assert.equal(result.ok, false);
    }

    assert.equal(help.run({ path: "agent-input" }, createSnapshot("")).ok, false);
});

test("Remaining Hotfix tools honor cancellation before execution", () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    for (const tool of [overwrite, patch]) {
        const result = run(tool, "original", {}, { signal: controller.signal });

        assert.equal(result.ok, false);
        assert.match(result.error, /cancelled/);
        assert.equal(result.proposedSource, undefined);
    }

    for (const [tool, args] of [[echo, "message"], [help, {}]]) {
        const result = tool.run(args, createSnapshot("original"), {
            signal: controller.signal
        });

        assert.equal(result.ok, false);
        assert.match(result.error, /cancelled/);
    }
});