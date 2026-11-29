const test = require("node:test");
const assert = require("node:assert/strict");

const { projectSources } = require("../ui/highlight-projection");

const {
    projectDiagnostics,
    getDecorationRuns,
    getDiagnosticRows
} = require("../ui/diagnostic-projection");

function diagnostic(start, end, severity = "error") {
    return { start, end, severity, code: "TEST", message: "Test diagnostic" };
}

function documentWith(prefix = "", raw = "", suffix = "") {
    return projectSources({ prefix, raw, suffix });
}

function texts(result, key) {
    return result[key].diagnostics.map(item =>
        result[key].text.slice(item.start, item.end));
}

test("Diagnostics are projected into their original source editors", () => {
    const document = documentWith("before", "inside", "after");

    const result = projectDiagnostics(document, [
        diagnostic(0, 6),
        diagnostic(7, 13),
        diagnostic(14, 19, "warning")
    ]);

    assert.deepEqual(texts(result, "prefix"), ["before"]);
    assert.deepEqual(texts(result, "raw"), ["inside"]);
    assert.deepEqual(texts(result, "suffix"), ["after"]);
    assert.equal(result.suffix.diagnostics[0].severity, "warning");
});

test("Diagnostics spanning source regions are split without including virtual separators", () => {
    const document = documentWith("abc", "def", "ghi");
    const result = projectDiagnostics(document, [diagnostic(1, 10)]);

    assert.deepEqual(texts(result, "prefix"), ["bc"]);
    assert.deepEqual(texts(result, "raw"), ["def"]);
    assert.deepEqual(texts(result, "suffix"), ["gh"]);
});

test("Mixed physical line endings map to native textarea offsets", () => {
    const raw = "a\r\nb\rc\n😀value";
    const document = documentWith("prefix\r\n", raw, "");
    const start = document.regions.raw.sourceStart + raw.indexOf("value");

    const result = projectDiagnostics(document, [diagnostic(start, start + 5)]);

    assert.equal(result.raw.text, "a\nb\nc\n😀value");
    assert.equal(result.raw.diagnostics[0].start, "a\nb\nc\n😀".length);
    assert.deepEqual(texts(result, "raw"), ["value"]);
});

test("CRLF split across source editors preserves independent newline coordinates", () => {
    const document = documentWith("abc\r", "\ndef", "");
    const result = projectDiagnostics(document, [
        diagnostic(document.source.indexOf("def"), document.source.length)
    ]);

    assert.equal(result.raw.text, "\ndef");
    assert.equal(result.raw.diagnostics[0].start, 1);
    assert.equal(result.raw.diagnostics[0].end, 4);
    assert.deepEqual(texts(result, "raw"), ["def"]);
});

test("A diagnostic in a virtual separator receives a zero-length preceding-editor marker", () => {
    const document = documentWith("abc", "def", "");
    const result = projectDiagnostics(document, [diagnostic(3, 4)]);

    assert.equal(result.prefix.diagnostics.length, 1);
    assert.equal(result.prefix.diagnostics[0].start, 3);
    assert.equal(result.prefix.diagnostics[0].end, 3);
    assert.equal(result.raw.diagnostics.length, 0);
});

test("Zero-length locations at the beginning of a region belong to that region", () => {
    const document = documentWith("abc", "def", "ghi");
    const result = projectDiagnostics(document, [diagnostic(4, 4)]);

    assert.equal(result.prefix.diagnostics.length, 0);
    assert.equal(result.raw.diagnostics.length, 1);
    assert.equal(result.raw.diagnostics[0].start, 0);
    assert.equal(result.raw.diagnostics[0].end, 0);
});

test("EOF locations use the last nonempty source region", () => {
    const document = documentWith("abc", "def\r\n", "");
    const result = projectDiagnostics(document, [
        diagnostic(document.source.length, document.source.length)
    ]);

    assert.equal(result.raw.diagnostics[0].start, 4);
    assert.equal(result.raw.diagnostics[0].end, 4);
    assert.equal(result.suffix.diagnostics.length, 0);
});

test("An empty document can represent a zero-length Raw location", () => {
    const result = projectDiagnostics(documentWith(), [diagnostic(0, 0)]);

    assert.equal(result.raw.diagnostics.length, 1);
    assert.equal(result.raw.diagnostics[0].start, 0);
    assert.equal(result.raw.diagnostics[0].end, 0);
});

test("Overlapping errors take precedence without modifying mirrored source text", () => {
    const text = "abcdefgh";
    const runs = getDecorationRuns(text, [
        diagnostic(1, 7, "warning"),
        diagnostic(3, 5)
    ]);

    assert.equal(runs.map(run => run.text).join(""), text);

    assert.deepEqual(runs, [
        { text: "a", severity: null },
        { text: "bc", severity: "warning" },
        { text: "de", severity: "error" },
        { text: "fg", severity: "warning" },
        { text: "h", severity: null }
    ]);
});

test("Point diagnostics never insert characters or displace source", () => {
    const text = "a\t😀\n";
    const runs = getDecorationRuns(text, [
        diagnostic(1, 1, "warning"),
        diagnostic(1, 1),
        diagnostic(text.length, text.length)
    ]);

    assert.equal(runs.map(run => run.text).join(""), text);
    assert.equal(runs.filter(run => run.point).length, 2);
    assert.ok(runs.filter(run => run.point).every(run => run.severity === "error"));
});

test("Newline-only ranges become visible point markers", () => {
    const runs = getDecorationRuns("a\nb", [diagnostic(1, 2)]);

    assert.equal(runs.map(run => run.text).join(""), "a\nb");
    assert.equal(runs.filter(run => run.point).length, 1);
});

test("Gutter rows combine multiple diagnostics and preserve trailing empty lines", () => {
    const text = "first\nsecond\n";
    const rows = getDiagnosticRows(text, [
        diagnostic(0, 3, "warning"),
        diagnostic(2, 4),
        diagnostic(6, 9, "warning"),
        diagnostic(text.length, text.length)
    ]);

    assert.deepEqual(rows.map(row => row.row), [0, 1, 2]);
    assert.deepEqual(rows.map(row => row.severity), ["error", "warning", "error"]);
    assert.equal(rows[0].diagnostics.length, 2);
});

test("Out-of-range diagnostics cannot produce invalid projections or display runs", () => {
    const document = documentWith("", "example", "");
    const invalid = [
        diagnostic(-1, 1),
        diagnostic(4, 2),
        diagnostic(0, 99),
        diagnostic(0.5, 1)
    ];

    const result = projectDiagnostics(document, invalid);

    assert.deepEqual(result.raw.diagnostics, []);

    const runs = getDecorationRuns(document.text, invalid);

    assert.deepEqual(runs, [{ text: "example", severity: null }]);
});