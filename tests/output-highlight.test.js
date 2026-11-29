const test = require("node:test");
const assert = require("node:assert/strict");

const {
    tokenizeOutput, validateSpans, MAX_SPANS
} = require("../ui/output-highlight");

const { flattenTokens } = require("../ui/highlight-projection");

function span(start, end, kind = "structural") {
    return { start, end, kind };
}

function tokenize(text, spans = []) {
    const tokens = tokenizeOutput(text, spans);

    assert.ok(tokens);
    assert.equal(flattenTokens(tokens), text);

    return tokens;
}

function decorated(text, type) {
    return { type, content: text };
}

test("Unknown command output receives no speculative error or success colors", () => {
    const text = "[Tool error] example\nExit code: 0\nERROR warning success\n";

    assert.deepEqual(tokenize(text), [text]);
});

test("Authoritative structural error and success markers receive distinct tokens", () => {
    const text = "[exec exit 0]\r\n[git exit 2]\r\n[Tool error] Failed.\n";

    assert.deepEqual(tokenize(text, [span(0, text.length)]), [
        decorated("[exec exit 0]", "output-success"),
        "\r\n",
        decorated("[git exit 2]", "output-error"),
        "\r\n",
        decorated("[Tool error] Failed.", "output-error"),
        "\n"
    ]);
});

test("Run headings and metadata preserve physical line endings", () => {
    const text = "========== RUN PREFIX ==========\r\nRoot folder: Example\rStarted: Today\n";

    const tokens = tokenize(text, [span(0, text.length)]);

    assert.deepEqual(tokens, [
        decorated("========== RUN PREFIX ==========", "output-heading"),
        "\r\n",
        decorated("Root folder: Example", "output-metadata"),
        "\r",
        decorated("Started: Today", "output-metadata"),
        "\n"
    ]);
});

test("Structured exit and signal information is colored conservatively", () => {
    const text = "Exit code: 0\nExit code: 1\nExit code: n/a\nSignal: none\nSignal: SIGTERM";

    const tokens = tokenize(text, [span(0, text.length)]);

    assert.deepEqual(tokens.filter(item => typeof item !== "string").map(item => item.type), [
        "output-success",
        "output-error",
        "output-metadata",
        "output-metadata",
        "output-warning"
    ]);
});

test("Only actual generated compression metadata is highlighted", () => {
    const marker = "[BLANK_LINES count=8]";
    const text = marker + "\n" + marker;

    assert.deepEqual(tokenize(text, [
        span(marker.length + 1, text.length, "compression")
    ]), [
        marker + "\n",
        decorated(marker, "output-compression")
    ]);
});

test("Only actual generated truncation annotations receive truncation styling", () => {
    const text = "abc…def…\r\n";

    assert.deepEqual(tokenize(text, [span(7, 8, "truncation")]), [
        "abc…def",
        decorated("…", "output-truncation"),
        "\r\n"
    ]);
});

test("Explicit severity metadata takes precedence over textual appearance", () => {
    const text = "Completed\nOrdinary-looking warning\n";

    assert.deepEqual(tokenize(text, [
        span(0, 9, "error"),
        span(10, text.length, "warning")
    ]), [
        decorated("Completed", "output-error"),
        "\n",
        decorated("Ordinary-looking warning\n", "output-warning")
    ]);
});

test("Unicode UTF-16 metadata offsets remain exact", () => {
    const text = "😀Ordinary\n[exec exit 0]";

    assert.deepEqual(tokenize(text, [
        span(text.indexOf("["), text.length)
    ]), [
        "😀Ordinary\n",
        decorated("[exec exit 0]", "output-success")
    ]);
});

test("ANSI colors apply only to ordinary output and do not override structural metadata", () => {
    const color = "\x1b[31m";
    const prefix = color + "Red content\n";
    const marker = "[exec exit 0]\n";
    const text = prefix + marker + "Normal";

    assert.deepEqual(tokenize(text, [
        span(prefix.length, prefix.length + marker.length)
    ]), [
        decorated(color, "ansi-control"),
        decorated("Red content\n", "ansi-fg-31"),
        decorated("[exec exit 0]", "output-success"),
        "\n",
        "Normal"
    ]);
});

test("Invalid or overlapping metadata produces plain-text fallback", () => {
    const text = "abcdefgh";

    for (const spans of [
        null,
        {},
        [span(-1, 2)],
        [span(3, 2)],
        [span(0, 99)],
        [span(0.5, 2)],
        [span(0, 0)],
        [span(0, 5), span(4, 8)],
        [span(5, 8), span(0, 4)],
        [span(0, 2, "arbitrary-css-class")],
        Array.from({ length: MAX_SPANS + 1 }, () => span(0, 1))
    ]) {
        assert.equal(validateSpans(text, spans), false);
        assert.equal(tokenizeOutput(text, spans), null);
    }
});

test("Output highlighting respects existing document size limits", () => {
    assert.equal(tokenizeOutput("x".repeat(200001)), null);
    assert.equal(tokenizeOutput("x\n".repeat(5001)), null);
    assert.equal(tokenizeOutput("x".repeat(10001)), null);
});

test("Empty output is valid and produces no tokens", () => {
    assert.deepEqual(tokenize("", []), []);
});