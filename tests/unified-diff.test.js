const test = require("node:test");
const assert = require("node:assert/strict");

const { parseUnifiedDiff, applyUnifiedDiff } = require("../agent/tools/patch/unified-diff");

const diff = (...lines) => lines.join("\n");

test("a single hunk replaces exact lines without mutating the original input", () => {
    const original = ["alpha", "beta", "gamma"];

    const patch = diff(
        "@@ -1,3 +1,3 @@",
        " alpha",
        "-beta",
        "+updated",
        " gamma"
    );

    assert.deepEqual(applyUnifiedDiff(original, true, patch), {
        lines: ["alpha", "updated", "gamma"],
        hunkCount: 1,
        addedLines: 1,
        removedLines: 1
    });

    assert.deepEqual(original, ["alpha", "beta", "gamma"]);
});

test("optional file headers, hunk labels and omitted counts are accepted", () => {
    const patch = diff(
        "--- a/example.txt",
        "+++ b/example.txt",
        "@@ -2 +2 @@ optional function label",
        "-old",
        "+new"
    );

    const result = applyUnifiedDiff(["first", "old", "last"], true, patch);

    assert.deepEqual(result.lines, ["first", "new", "last"]);
    assert.equal(result.hunkCount, 1);
});

test("multiple hunks use original positions and cumulative new-file offsets", () => {
    const original = ["a", "b", "c", "d", "e", "f"];

    const patch = diff(
        "@@ -2 +2,2 @@",
        "-b",
        "+B",
        "+extra",
        "@@ -5,2 +6 @@",
        "-e",
        "-f",
        "+F"
    );

    const result = applyUnifiedDiff(original, true, patch);

    assert.deepEqual(result, {
        lines: ["a", "B", "extra", "c", "d", "F"],
        hunkCount: 2,
        addedLines: 3,
        removedLines: 3
    });
});

test("empty old ranges support insertion at the beginning, middle and end", () => {
    const original = ["a", "b", "c"];

    const patch = diff(
        "@@ -0,0 +1 @@",
        "+first",
        "@@ -1,0 +3 @@",
        "+middle",
        "@@ -3,0 +6 @@",
        "+last"
    );

    assert.deepEqual(
        applyUnifiedDiff(original, true, patch).lines,
        ["first", "a", "middle", "b", "c", "last"]
    );

    assert.deepEqual(
        applyUnifiedDiff([], false, "@@ -0,0 +1 @@\n+first").lines,
        ["first"]
    );
});

test("empty new ranges support deletions including the entire file", () => {
    const original = ["a", "b", "c"];

    const patch = diff(
        "@@ -1 +0,0 @@",
        "-a",
        "@@ -3 +1,0 @@",
        "-c"
    );

    assert.deepEqual(applyUnifiedDiff(original, true, patch).lines, ["b"]);

    assert.deepEqual(
        applyUnifiedDiff(["only"], false, "@@ -1 +0,0 @@\n-only").lines,
        []
    );
});

test("context and replacement records preserve whitespace and literal marker text", () => {
    const original = ["", "  old  ", "\tlast"];

    const patch = diff(
        "@@ -1,3 +1,4 @@",
        " ",
        "-  old  ",
        "+  new  ",
        "+",
        " \tlast"
    );

    assert.deepEqual(applyUnifiedDiff(original, true, patch).lines, [
        "", "  new  ", "", "\tlast"
    ]);

    const literal = diff(
        "@@ -1 +1,3 @@",
        "-old",
        "+++ literal text",
        "+@@ literal hunk",
        "+\\ No newline at end of file"
    );

    assert.deepEqual(applyUnifiedDiff(["old"], true, literal).lines, [
        "++ literal text",
        "@@ literal hunk",
        "\\ No newline at end of file"
    ]);
});

test("LF, CRLF and standalone CR diff transport produce identical hunks", () => {
    const source = diff("@@ -1 +1 @@", "-old", "+new");

    for (const ending of ["\n", "\r\n", "\r"]) {
        const patch = source.replaceAll("\n", ending);

        assert.deepEqual(parseUnifiedDiff(patch), parseUnifiedDiff(source));
        assert.deepEqual(parseUnifiedDiff(patch + ending), parseUnifiedDiff(source));
    }
});

test("context and removal mismatches never trigger fuzzy matching", () => {
    const original = ["different", "old", "last"];

    assert.throws(() => applyUnifiedDiff(original, true, diff(
        "@@ -1 +1 @@",
        "-old",
        "+new"
    )), /Removal mismatch at original file line 1/);

    assert.throws(() => applyUnifiedDiff(original, true, diff(
        "@@ -1,2 +1,2 @@",
        " wrong context",
        "-old",
        "+new"
    )), /Context mismatch at original file line 1/);

    assert.throws(() => applyUnifiedDiff([" old"], true, diff(
        "@@ -1 +1 @@",
        "-old",
        "+new"
    )), /Removal mismatch/);
});

test("a mismatched later hunk leaves the original input unchanged", () => {
    const original = Object.freeze(["a", "b", "c", "d"]);

    const patch = diff(
        "@@ -1 +1 @@",
        "-a",
        "+A",
        "@@ -4 +4 @@",
        "-incorrect",
        "+D"
    );

    assert.throws(() => applyUnifiedDiff(original, true, patch), /Removal mismatch.*line 4/);
    assert.deepEqual(original, ["a", "b", "c", "d"]);
});

test("malformed headers and invalid ranges are rejected", () => {
    const invalid = [
        "",
        "@@ invalid @@",
        "@@ -0 +1 @@\n-old\n+new",
        "@@ -1 +0 @@\n-old\n+new",
        "@@ -9007199254740992 +1 @@\n-old\n+new",
        "@@ -9007199254740991,2 +1 @@\n-old\n+new",
        "@@ -1,-1 +1 @@\n-old\n+new",
        "@@ -1,0 +1,0 @@",
        "--- a/file\n@@ -1 +1 @@\n-old\n+new",
        "+++ b/file\n@@ -1 +1 @@\n-old\n+new"
    ];

    for (const patch of invalid) {
        assert.throws(() => parseUnifiedDiff(patch), Error, patch);
    }
});

test("incorrect hunk body counts and unprefixed lines are rejected", () => {
    const invalid = [
        diff("@@ -1,2 +1 @@", "-a", "+b"),
        diff("@@ -1 +1,2 @@", "-a", "+b"),
        diff("@@ -1 +1 @@", "-a", "-b", "+c"),
        diff("@@ -1 +1 @@", "-a", "+b", "+c"),
        diff("@@ -1 +1 @@", "-a", "unprefixed"),
        diff("@@ -1,2 +1,2 @@", " ", "", "-a", "+b"),
        diff("@@ -1 +1 @@", " unchanged"),
        diff("@@ -1 +1 @@", "-a", "+b", "")
            + "\n"
    ];

    for (const patch of invalid) {
        assert.throws(() => parseUnifiedDiff(patch), Error, patch);
    }
});

test("out-of-bounds old coordinates and incorrect new coordinates are rejected", () => {
    const original = ["a", "b", "c"];

    assert.throws(() => applyUnifiedDiff(original, true, diff(
        "@@ -4 +4 @@",
        "-d",
        "+D"
    )), /exceeds the original file length/);

    assert.throws(() => applyUnifiedDiff(original, true, diff(
        "@@ -2 +3 @@",
        "-b",
        "+B"
    )), /New-file coordinate mismatch/);

    assert.throws(() => applyUnifiedDiff(original, true, diff(
        "@@ -1 +1,2 @@",
        "-a",
        "+A",
        "+extra",
        "@@ -3 +3 @@",
        "-c",
        "+C"
    )), /New-file coordinate mismatch/);
});

test("overlapping, reversed and ambiguous insertion hunks are rejected", () => {
    const original = ["a", "b", "c"];

    const invalid = [
        diff(
            "@@ -1,2 +1,2 @@",
            " a",
            "-b",
            "+B",
            "@@ -2 +2 @@",
            "-b",
            "+again"
        ),
        diff(
            "@@ -3 +3 @@",
            "-c",
            "+C",
            "@@ -1 +1 @@",
            "-a",
            "+A"
        ),
        diff(
            "@@ -1,0 +2 @@",
            "+first",
            "@@ -1,0 +3 @@",
            "+second"
        )
    ];

    for (const patch of invalid) {
        assert.throws(() => applyUnifiedDiff(original, true, patch), /overlap|out of order|Ambiguous/);
    }
});

test("final-newline markers are accepted only at valid original and updated EOF positions", () => {
    const marker = "\\ No newline at end of file";

    const patch = diff(
        "@@ -2 +2 @@",
        "-old",
        marker,
        "+new",
        marker
    );

    assert.deepEqual(applyUnifiedDiff(["first", "old"], false, patch).lines, [
        "first", "new"
    ]);

    assert.throws(() => applyUnifiedDiff(["first", "old"], true, patch),
        /Old-file final-newline marker/);

    assert.throws(() => applyUnifiedDiff(["first", "old", "last"], false, patch),
        /Old-file final-newline marker/);

    const context = diff(
        "@@ -1,2 +1,2 @@",
        "-first",
        "+updated",
        " last",
        marker
    );

    assert.deepEqual(applyUnifiedDiff(["first", "last"], false, context).lines, [
        "updated", "last"
    ]);
});

test("misplaced, duplicated and contradictory final-newline markers are rejected", () => {
    const marker = "\\ No newline at end of file";

    assert.throws(() => parseUnifiedDiff(diff(
        "@@ -1 +1 @@",
        marker,
        "-old",
        "+new"
    )), /Misplaced/);

    assert.throws(() => parseUnifiedDiff(diff(
        "@@ -1 +1 @@",
        "-old",
        marker,
        marker,
        "+new"
    )), /duplicate/);

    assert.throws(() => applyUnifiedDiff(["old", "last"], false, diff(
        "@@ -1 +1 @@",
        "-old",
        "+new",
        marker
    )), /final output line/);

    assert.throws(() => applyUnifiedDiff(["old"], true, diff(
        "@@ -1 +1 @@",
        "-old",
        "+new",
        marker
    )), /changing the original final-newline behavior/);

    assert.throws(() => applyUnifiedDiff(["old"], false, diff(
        "@@ -1 +1,2 @@",
        "-old",
        "+new",
        "+"
    )), /introduce a final newline/);
});

test("multi-file patches and file creation or deletion headers are rejected", () => {
    const invalid = [
        diff(
            "--- /dev/null",
            "+++ b/file",
            "@@ -0,0 +1 @@",
            "+new"
        ),
        diff(
            "--- a/file",
            "+++ /dev/null",
            "@@ -1 +0,0 @@",
            "-old"
        ),
        diff(
            "--- a/first",
            "+++ b/first",
            "@@ -1 +1 @@",
            "-a",
            "+A",
            "--- a/second",
            "+++ b/second",
            "@@ -1 +1 @@",
            "-b",
            "+B"
        ),
        "diff --git a/file b/file\n@@ -1 +1 @@\n-old\n+new"
    ];

    for (const patch of invalid) {
        assert.throws(() => parseUnifiedDiff(patch), Error, patch);
    }
});

test("large unchanged ranges and hunk bodies support cooperative cancellation", () => {
    const original = Array.from({ length: 10000 }, (_, i) => `line-${i}`);
    const patch = diff("@@ -10000 +10000 @@", "-line-9999", "+last");

    let calls = 0;

    assert.throws(() => applyUnifiedDiff(original, true, patch, () => {
        if (++calls === 10) throw new Error("Cancelled");
    }), /Cancelled/);

    assert.equal(original[9999], "line-9999");

    const result = applyUnifiedDiff(original, true, patch);

    assert.equal(result.lines.length, original.length);
    assert.equal(result.lines[9999], "last");
    assert.equal(original[9999], "line-9999");
});