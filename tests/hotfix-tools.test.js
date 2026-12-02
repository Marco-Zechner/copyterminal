const test = require("node:test");
const assert = require("node:assert/strict");

const { createSnapshot } = require("../agent/hotfix/document");
const { validateToolResult } = require("../agent/tools/tool-result");

const read = require("../agent/hotfix/read");
const search = require("../agent/hotfix/search");
const replace = require("../agent/hotfix/replace");

const path = "agent-input";

function run(tool, source, args = {}, context = {}) {
    const snapshot = createSnapshot(source);
    const result = validateToolResult(tool.run({ path, ...args }, snapshot, context));

    assert.equal(snapshot.source, source);

    return result;
}

test("Hotfix read returns virtual document metadata and selected lines", () => {
    const result = run(read, "first\r\nsecond\nthird", { start: "1", lines: "1" });

    assert.equal(result.ok, true, result.error);
    assert.match(result.output, /Target: agent-input/);
    assert.match(result.output, /Line endings: mixed/);
    assert.match(result.output, /Content \(start=1, lines=1\):\r\nsecond\r\n/);
    assert.doesNotMatch(result.output, /third/);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix read supports empty documents and zero requested lines", () => {
    for (const source of ["", "first\nsecond"]) {
        const result = run(read, source, { lines: "0" });

        assert.equal(result.ok, true, result.error);
        assert.match(result.output, /lines=0/);
    }
});

test("Hotfix read rejects malformed line arguments", () => {
    for (const value of ["", "-1", "1.5", "NaN", "1e2"]) {
        assert.equal(run(read, "text", { start: value }).ok, false);
        assert.equal(run(read, "text", { lines: value }).ok, false);
    }
});

test("Hotfix search supports case-insensitive literal matching", () => {
    const result = run(search, "before\r\nTARGET\nother\rtarget", {
        query: "target", linesAround: "1"
    });

    assert.equal(result.ok, true, result.error);
    assert.match(result.output, /DOCUMENT "agent-input":2/);
    assert.match(result.output, /DOCUMENT "agent-input":4/);
    assert.match(result.output, /Matches displayed: 2/);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix search supports case-sensitive regex matching", () => {
    const result = run(search, "item12\nItem13\nitemxx", {
        query: "^item\\d+$", regex: "true", caseSensitive: "true"
    });

    assert.equal(result.ok, true, result.error);
    assert.match(result.output, /DOCUMENT "agent-input":1/);
    assert.match(result.output, /Matches displayed: 1/);
    assert.doesNotMatch(result.output, /DOCUMENT "agent-input":2/);
});

test("Hotfix search reports entry limits", () => {
    const result = run(search, "x\nx\nx", { query: "x", maxEntries: "1" });

    assert.equal(result.ok, true, result.error);
    assert.match(result.output, /Matches found: at least 1/);
    assert.match(result.output, /\[ENTRY LIMIT\]/);
});

test("Hotfix search reports no matches", () => {
    const result = run(search, "original", { query: "missing" });

    assert.equal(result.ok, true, result.error);
    assert.match(result.output, /\[NO MATCHES\]/);
});

test("Hotfix search rejects invalid query and options", () => {
    for (const args of [
        {},
        { query: "[" , regex: "true" },
        { query: "x", regex: "invalid" },
        { query: "x", maxEntries: "0" },
        { query: "x", linesAround: "-1" },
        { query: "x", all: "true" }
    ]) {
        assert.equal(run(search, "x", args).ok, false);
    }
});

test("Hotfix replacement defaults to the first match", () => {
    const result = run(replace, "old old", {
        oldContent: "old", newContent: "new"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new old");
    assert.equal(result.changed, true);
});

test("Hotfix replacement preserves unrelated mixed line endings", () => {
    const source = "old\r\nkeep\nold\rkeep\r\nold";

    const result = run(replace, source, {
        oldContent: "old", newContent: "new",
        count: "0", expected: "3"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "new\r\nkeep\nnew\rkeep\r\nnew");
    assert.equal(result.proposedHash, createSnapshot(result.proposedSource).hash);
});

test("Hotfix replacement matches normalized newlines", () => {
    const result = run(replace, "A\r\nB\nC\rD", {
        oldContent: "B\r\nC", newContent: "replacement",
        count: "0", expected: "1"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nreplacement\rD");
});

test("Hotfix replacement preserves inserted payload line endings", () => {
    const result = run(replace, "A\r\nold\nZ", {
        oldContent: "old", newContent: "B\rC\r\nD"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "A\r\nB\rC\r\nD\nZ");
});

test("Hotfix replacement supports guarded marker removal", () => {
    const marker = "@" + "~~:invalid";
    const source = "original\n" + marker;

    const result = run(replace, source, {
        oldContent: "\n" + marker,
        newContent: "",
        count: "0", expected: "1",
        expectedHash: createSnapshot(source).hash
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "original");
});

test("Hotfix replacement supports final newline modifications", () => {
    const result = run(replace, "original\n", {
        oldContent: "original\n", newContent: "original"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "original");
});

test("Hotfix replacement rejects stale hashes", () => {
    const result = run(replace, "old", {
        oldContent: "old", newContent: "new",
        expectedHash: createSnapshot("different").hash
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /hash mismatch/i);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix replacement rejects unexpected match counts", () => {
    const result = run(replace, "old old", {
        oldContent: "old", newContent: "new",
        count: "0", expected: "1"
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /count mismatch/i);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix replacement rejects zero matches by default", () => {
    const result = run(replace, "original", {
        oldContent: "missing", newContent: "new"
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /0 replacements/);
});

test("Hotfix replacement allows explicitly expected zero matches", () => {
    const result = run(replace, "original", {
        oldContent: "missing", newContent: "new",
        count: "0", expected: "0"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix dry run returns a proposed hash but no proposed source", () => {
    const result = run(replace, "old\r\ntext", {
        oldContent: "old", newContent: "new", dryRun: "true"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.dryRun, true);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
    assert.equal(result.proposedHash, createSnapshot("new\r\ntext").hash);
});

test("Hotfix identical replacement is reported as unchanged", () => {
    const result = run(replace, "original", {
        oldContent: "original", newContent: "original"
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, false);
    assert.equal(result.proposedSource, undefined);
});

test("Hotfix whitespace-insensitive edits require preview guards", () => {
    const source = "    old value\nother";
    const args = {
        oldContent: "old   value",
        newContent: "replacement",
        whitespaceInsensitive: "true"
    };

    const preview = run(replace, source, { ...args, dryRun: "true" });

    assert.equal(preview.ok, true, preview.error);
    assert.equal(run(replace, source, args).ok, false);

    const result = run(replace, source, {
        ...args,
        expected: "1",
        expectedHash: createSnapshot(source).hash
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.proposedSource, "replacement\nother");
    assert.equal(result.proposedHash, preview.proposedHash);
});

test("Hotfix whitespace-insensitive matching refuses ambiguity", () => {
    const result = run(replace, "  old\nold", {
        oldContent: "old", newContent: "new",
        whitespaceInsensitive: "true", dryRun: "true"
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /ambiguous/i);
});

test("Hotfix replacement rejects accidental newline merging", () => {
    const result = run(replace, "A\rX\nB", {
        oldContent: "X", newContent: ""
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /merge unrelated line endings/);
});

test("Restricted tools independently reject nonvirtual targets", () => {
    for (const tool of [read, search, replace]) {
        for (const target of ["", ".", "../agent-input", "C:/file.txt", "Agent-input"]) {
            const result = run(tool, "original", { path: target });

            assert.equal(result.ok, false);
            assert.match(result.error, /Filesystem paths are forbidden/);
            assert.equal(result.proposedSource, undefined);
        }
    }
});

test("Restricted tools reject unsupported arguments at execution time", () => {
    for (const tool of [read, search, replace]) {
        const result = run(tool, "original", { unexpected: "true" });

        assert.equal(result.ok, false);
        assert.match(result.error, /Unsupported argument/);
    }
});

test("Restricted tools honor an already aborted signal", () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    for (const tool of [read, search, replace]) {
        const result = run(tool, "original", {}, { signal: controller.signal });

        assert.equal(result.ok, false);
        assert.match(result.error, /cancelled/);
        assert.equal(result.proposedSource, undefined);
    }
});