const test = require("node:test");
const assert = require("node:assert/strict");
const { formatParseError } = require("../ui/agent-diagnostics");

test("Agent syntax diagnostics include error location and surrounding source", () => {
    const source = ["first", "second", "third", "invalid", "fifth", "sixth", "seventh"].join("\n");

    const output = formatParseError({
        error: "Invalid invocation.",
        line: 4,
        column: 3
    }, source, "Run");

    assert.match(output, /AGENT SYNTAX ERROR/);
    assert.match(output, /Action: Run/);
    assert.match(output, /Location: line 4, column 3/);
    assert.match(output, /Error: Invalid invocation\./);
    assert.match(output, /  2 \| second/);
    assert.match(output, /> 4 \| invalid/);
    assert.ok(output.includes("    |   ^"));
    assert.match(output, /  6 \| sixth/);
    assert.doesNotMatch(output, /first|seventh/);
    assert.match(output, /No tools executed/);
});

test("Agent syntax diagnostics support LF, CRLF and CR input", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = ["first", "\tinvalid", "third"].join(eol);

        const output = formatParseError({
            error: "Invalid input.",
            line: 2,
            column: 2
        }, source, "Tools");

        assert.match(output, /Action: Tools/);
        assert.ok(output.includes("> 2 | \tinvalid"));
        assert.ok(output.includes("    | \t^"));
        assert.match(output, /Location: line 2, column 2/);
    }
});

test("Agent syntax diagnostics handle empty input and end-of-file errors", () => {
    const empty = formatParseError({
        error: "Missing marker.",
        line: 1,
        column: 1
    }, "", "Run");

    assert.ok(empty.includes("> 1 | \r\n    | ^"));

    const eof = formatParseError({
        error: "Missing closing marker.",
        line: 3,
        column: 1
    }, "first\nsecond\n", "Run");

    assert.ok(eof.includes("> 3 | \r\n    | ^"));
    assert.match(eof, /Location: line 3, column 1/);
});