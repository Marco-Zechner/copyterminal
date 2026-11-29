const test = require("node:test");
const assert = require("node:assert/strict");

const { parse } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");

const {
    diagnoseAgent,
    MAX_SOURCE_LENGTH,
    MAX_DIAGNOSTICS
} = require("../agent/diagnostics");

const tools = new Set(toolNames);
const start = "@agent-" + "start";
const end = "@agent-" + "end";
const fence = String.fromCharCode(96).repeat(3);

function batch(body, eol = "\n") {
    return [start, body, end].join(eol);
}

function singleDiagnostic(source) {
    const result = diagnoseAgent(source);

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);

    const diagnostic = result.diagnostics[0];

    assert.ok(Number.isInteger(diagnostic.start));
    assert.ok(Number.isInteger(diagnostic.end));
    assert.ok(diagnostic.start >= 0);
    assert.ok(diagnostic.end >= diagnostic.start);
    assert.ok(diagnostic.end <= source.length);

    return diagnostic;
}

test("Agent diagnostics report the exact unknown invocation range", () => {
    const source = batch("  ~~:nonexistent path=example.txt");
    const diagnostic = singleDiagnostic(source);

    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.code, "AGENT_SYNTAX");
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "~~:nonexistent");
    assert.match(diagnostic.message, /Unknown Agent invocation/);
});

test("Duplicate arguments underline the repeated argument name", () => {
    const source = batch("~~:read path=first path=second");
    const diagnostic = singleDiagnostic(source);

    assert.equal(diagnostic.start, source.lastIndexOf("path="));
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "path");
    assert.match(diagnostic.message, /Duplicate argument/);
});

test("Unterminated quoted arguments retain exact source ranges", () => {
    const source = batch('~~:read path="unfinished value');
    const diagnostic = singleDiagnostic(source);

    assert.equal(source.slice(diagnostic.start, diagnostic.end), '"unfinished value');
    assert.match(diagnostic.message, /Unterminated quoted value/);
});

test("Unexpected quotation marks receive a one-character diagnostic range", () => {
    const source = batch('~~:read path=abc"def');
    const diagnostic = singleDiagnostic(source);

    assert.equal(source.slice(diagnostic.start, diagnostic.end), '"');
    assert.match(diagnostic.message, /Unexpected quotation mark/);
});

test("Missing argument values can produce zero-length locations", () => {
    const source = batch("~~:read path=");
    const diagnostic = singleDiagnostic(source);

    assert.equal(diagnostic.start, source.indexOf("path=") + "path=".length);
    assert.equal(diagnostic.end, diagnostic.start);
    assert.match(diagnostic.message, /Missing value/);
});

test("Missing Agent boundary markers produce end-of-document locations", () => {
    for (const source of ["~~:echo missing start", start + "\r\n~~:echo missing end"]) {
        const diagnostic = singleDiagnostic(source);

        assert.equal(diagnostic.start, source.length);
        assert.equal(diagnostic.end, source.length);
        assert.match(diagnostic.message, /Missing @agent-/);
    }
});

test("Missing closing code fences identify the opening fence", () => {
    const source = [start, "~~:write path=example.txt", fence + "text", "payload", end].join("\n");
    const diagnostic = singleDiagnostic(source);

    assert.equal(source.slice(diagnostic.start, diagnostic.end), fence + "text");
    assert.match(diagnostic.message, /Missing closing code fence/);
});

test("Explicit invalidation is represented by its complete marker", () => {
    const source = batch("~~:echo before\n  @~~:invalid\n~~:echo after");
    const diagnostic = singleDiagnostic(source);

    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.code, "AGENT_INVALIDATED");
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "@~~:invalid");
});

test("Invalid section arguments receive a diagnostic over their argument text", () => {
    const source = batch("~~:section timeout=-1");
    const diagnostic = singleDiagnostic(source);

    assert.equal(source.slice(diagnostic.start, diagnostic.end), "timeout=-1");
    assert.match(diagnostic.message, /timeout/);
});

test("Diagnostic offsets preserve mixed line endings and UTF-16 source positions", () => {
    const source = "Outside 😀\r\n" + start + "\r~~:echo 😀\n~~:read path=😀\"broken\r\n" + end;
    const diagnostic = singleDiagnostic(source);
    const parsed = parse(source, tools);

    assert.equal(diagnostic.start, source.indexOf('"'));
    assert.equal(diagnostic.end, source.indexOf('"') + 1);
    assert.equal(parsed.startOffset, diagnostic.start);
    assert.equal(parsed.endOffset, diagnostic.end);
    assert.equal(parsed.line, 4);
    assert.equal(parsed.column, Array.from("~~:read path=😀").length + 1);
});

test("Unknown content is reported as a warning without changing parser acceptance", () => {
    const source = batch("  This is unknown content.\r\n\r\n~~:echo hello\nAnother unknown block.");
    const result = diagnoseAgent(source);

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.omitted, 0);

    for (const diagnostic of result.diagnostics) {
        assert.equal(diagnostic.severity, "warning");
        assert.equal(diagnostic.code, "AGENT_UNKNOWN_CONTENT");
    }

    assert.equal(source.slice(result.diagnostics[0].start, result.diagnostics[0].end),
        "This is unknown content.");

    assert.equal(source.slice(result.diagnostics[1].start, result.diagnostics[1].end),
        "Another unknown block.");

    const parsed = parse(source, tools);

    assert.equal(parsed.ok, true);
    assert.equal(parsed.modules.filter(module => module.type === "unknown").length, 2);
});

test("Standalone fenced examples are warnings, not executable invocations", () => {
    const source = batch([fence + "text", "~~:nonexistent", fence].join("\n"));
    const diagnostic = singleDiagnostic(source);

    assert.equal(diagnostic.severity, "warning");
    assert.equal(diagnostic.code, "AGENT_UNKNOWN_CONTENT");
    assert.equal(parse(source, tools).ok, true);
});

test("Payload contents and text outside boundaries do not become Agent diagnostics", () => {
    const source = [
        "External text",
        start,
        "~~:write path=example.txt",
        fence,
        "~~:nonexistent",
        "This is a literal payload.",
        fence,
        end,
        "External text"
    ].join("\n");

    assert.deepEqual(diagnoseAgent(source), {
        ok: true,
        diagnostics: [],
        omitted: 0
    });
});

test("Empty editors and corrected Agent source clear diagnostics", () => {
    for (const source of ["", " \r\n\t", batch("~~:echo corrected")]) {
        assert.deepEqual(diagnoseAgent(source), {
            ok: true,
            diagnostics: [],
            omitted: 0
        });
    }
});

test("Live validation bounds input length and warning count", () => {
    assert.equal(diagnoseAgent(null).ok, false);
    assert.equal(diagnoseAgent("x".repeat(MAX_SOURCE_LENGTH + 1)).ok, false);

    const source = batch(Array.from({ length: MAX_DIAGNOSTICS + 10 }, (_, index) =>
        `Unknown ${index}\n~~:echo ${index}`).join("\n"));

    const result = diagnoseAgent(source);

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, MAX_DIAGNOSTICS);
    assert.equal(result.omitted, 10);
});