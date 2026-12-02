const test = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../agent/hotfix/parser");
const { diagnose, MAX_SOURCE_LENGTH } = require("../ui/hotfix-diagnostics");
const { normalizeResult } = require("../ui/live-diagnostics");

function batch(...lines) {
    return ["@hotfix-start", ...lines, "@hotfix-end"].join("\r\n");
}

test("Empty Hotfix source does not require parser invocation", async () => {
    for (const source of ["", " ", "\r\n\t"]) {
        const result = await diagnose(source, () => {
            throw new Error("Empty source must not invoke parser");
        });

        assert.deepEqual(result, { ok: true, diagnostics: [], omitted: 0 });
    }
});

test("Valid Hotfix source reports no syntax errors", async () => {
    const source = batch('~~:read path="agent-input"', "~~:echo message");

    assert.deepEqual(await diagnose(source, parse), {
        ok: true, diagnostics: [], omitted: 0
    });
});

test("Unsupported tools produce a source-ranged diagnostic", async () => {
    const source = batch("~~:exec forbidden");
    const result = await diagnose(source, parse);

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].severity, "error");
    assert.equal(normalizeResult(result, source.length).ok, true);
    assert.match(result.diagnostics[0].message, /exec|unsupported|unknown/i);
});

test("Filesystem targets produce a restricted-document diagnostic", async () => {
    const source = batch('~~:read path="README.md"');
    const result = await diagnose(source, parse);

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);
    assert.match(result.diagnostics[0].message, /agent-input/);
    assert.equal(normalizeResult(result, source.length).ok, true);
});

test("Malformed Hotfix envelopes preserve valid diagnostic coordinates", async () => {
    const sources = [
        "@hotfix-start",
        "@hotfix-end",
        "@hotfix-start\r\n~~:read",
        "@hotfix-start\r\n@hotfix-start\r\n@hotfix-end",
        "@hotfix-start\r\n@hotfix-end\r\nunexpected content"
    ];

    for (const source of sources) {
        const result = await diagnose(source, parse);

        assert.equal(result.ok, true, JSON.stringify({ source, result }));
        assert.equal(result.diagnostics.length, 1);
        assert.equal(normalizeResult(result, source.length).ok, true);
    }
});

test("Agent invalidation markers can be edited through Hotfix payloads", async () => {
    const fence = "`".repeat(3);
    const invalidation = "@~~:" + "invalid";

    const source = batch(
        '~~:replace path="agent-input" count=0 expected=1',
        fence, invalidation, fence,
        fence, "", fence
    );

    assert.deepEqual(await diagnose(source, parse), {
        ok: true, diagnostics: [], omitted: 0
    });
});

test("Large diagnostic requests are rejected before parsing", async () => {
    const source = "a".repeat(MAX_SOURCE_LENGTH + 1);

    const result = await diagnose(source, () => {
        throw new Error("Oversized source must not invoke parser");
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /limited/);
});

test("Invalid source types are rejected", async () => {
    for (const source of [null, undefined, {}, 123]) {
        assert.equal((await diagnose(source, parse)).ok, false);
    }
});

test("Invalid parser responses cannot produce guessed diagnostic ranges", async () => {
    const source = "sample";

    const invalidResults = [
        null,
        {},
        { ok: false, error: "missing offsets" },
        { ok: false, error: "negative", startOffset: -1, endOffset: 2 },
        { ok: false, error: "reversed", startOffset: 3, endOffset: 2 },
        { ok: false, error: "overflow", startOffset: 0, endOffset: 100 },
        { ok: false, error: "fractional", startOffset: 0.5, endOffset: 2 }
    ];

    for (const invalid of invalidResults) {
        assert.equal((await diagnose(source, () => invalid)).ok, false);
    }
});

test("Asynchronous validation receives the exact physical source", async () => {
    const source = "@hotfix-start\r\n~~:echo text\n@hotfix-end\r";

    const result = await diagnose(source, async received => {
        assert.equal(received, source);
        return parse(received);
    });

    assert.deepEqual(result, { ok: true, diagnostics: [], omitted: 0 });
});

test("Diagnostic ranges retain original mixed-ending source offsets", async () => {
    const source = "@hotfix-start\r\n~~:echo valid\n~~:read path=\"wrong\"\r@hotfix-end";
    const parsed = parse(source);
    const result = await diagnose(source, parse);

    assert.equal(parsed.ok, false);
    assert.equal(result.ok, true);
    assert.equal(result.diagnostics[0].start, parsed.startOffset);
    assert.equal(result.diagnostics[0].end, parsed.endOffset);
    assert.equal(normalizeResult(result, source.length).ok, true);
});