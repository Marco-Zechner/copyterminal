const test = require("node:test");
const assert = require("node:assert/strict");
const { extractHotfix } = require("../agent/parser");
const agent = require("../agent");
const hotfix = require("../agent/hotfix/parser");

const agentStart = "@agent-" + "start";
const agentEnd = "@agent-" + "end";
const hotfixStart = "@hotfix-" + "start";
const hotfixEnd = "@hotfix-" + "end";
const invalidation = "@" + "~~:invalid";
const fence = "`".repeat(3);

function agentBatch(...lines) {
    return [agentStart, ...lines, agentEnd].join("\n");
}

function hotfixBatch(...lines) {
    return [hotfixStart, ...lines, hotfixEnd].join("\n");
}

test("Ordinary Agent source does not require extraction", () => {
    const source = agentBatch("~~:echo message");

    assert.deepEqual(extractHotfix(source), { ok: true, kind: "none" });
    assert.equal(agent.parse(source).ok, true);
});

test("Standalone Hotfix is recognized without modifying its source", () => {
    const source = "\r\n" + hotfixBatch("~~:help") + "\r\n ";

    assert.deepEqual(extractHotfix(source), {
        ok: true, kind: "standalone", hotfixSource: source
    });

    assert.equal(hotfix.parse(source).ok, true);
});

test("Combined input preserves every character of both source documents", () => {
    const original = "Prefix\r\n" + agentStart + "\r\n"
        + "~~:echo original\n" + agentEnd + "\r\n \r\n";

    const correction = hotfixStart + "\r\n"
        + '~~:read path="agent-input"\n' + hotfixEnd + "\r";

    const result = extractHotfix(original + correction);

    assert.deepEqual(result, {
        ok: true, kind: "combined",
        agentSource: original, hotfixSource: correction
    });

    assert.equal(result.agentSource + result.hotfixSource, original + correction);
});

test("Extraction does not require valid Agent invocations", () => {
    const original = agentBatch("~~:nonexistent-tool") + "\n\n";
    const correction = hotfixBatch("~~:help");

    assert.equal(agent.parse(original).ok, false);

    const result = extractHotfix(original + correction);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(result.hotfixSource, correction);
});

test("Extraction preserves Agent invalidation outside its envelope", () => {
    const original = agentBatch("~~:echo message") + "\n" + invalidation + "\n\n";

    const result = extractHotfix(original + hotfixBatch("~~:help"));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(agent.parse(result.agentSource).code, "AGENT_INVALIDATED");
});

test("Extraction preserves invalidation within Agent payloads", () => {
    const original = agentBatch(
        '~~:replace path="example.txt"',
        fence, invalidation, fence,
        fence, "replacement", fence
    ) + "\n";

    const result = extractHotfix(original + hotfixBatch("~~:help"));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(agent.parse(result.agentSource).code, "AGENT_INVALIDATED");
});

test("Hotfix boundary examples inside Agent payloads are literal", () => {
    const source = agentBatch(
        '~~:write path="example.txt"',
        fence, hotfixStart, "~~:help", hotfixEnd, fence
    );

    assert.deepEqual(extractHotfix(source), { ok: true, kind: "none" });
    assert.equal(agent.parse(source).ok, true);
});

test("Agent boundary examples inside Hotfix payloads are literal", () => {
    const original = agentBatch("~~:echo original") + "\n\n";

    const correction = hotfixBatch(
        '~~:replace path="agent-input"',
        fence, agentStart, agentEnd, fence,
        fence, hotfixStart, hotfixEnd, fence
    );

    const result = extractHotfix(original + correction);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(result.hotfixSource, correction);
    assert.equal(hotfix.parse(correction).ok, true);
});

test("Longer payload fences preserve shorter nested examples", () => {
    const outer = fence + "`";
    const original = agentBatch(
        '~~:write path="example.md"',
        outer, fence, hotfixStart, hotfixEnd, fence, outer
    ) + "\n\n";

    const result = extractHotfix(original + hotfixBatch("~~:help"));

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
});

test("Escaped boundary lines use the existing structural recognition rules", () => {
    const original = "\\" + agentStart + "\n~~:echo original\n\\" + agentEnd + "\n";
    const correction = "\\" + hotfixStart + "\n~~:help\n\\" + hotfixEnd;

    const result = extractHotfix(original + correction);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(result.hotfixSource, correction);
});

test("Escaped-line transport preserves original source", () => {
    const original = [agentStart, "~~:echo original", agentEnd]
        .map(line => line + "\\").join("\r\n") + "\r\n";

    const correction = [hotfixStart, "~~:help", hotfixEnd]
        .map(line => line + "\\").join("\n");

    const result = extractHotfix(original + correction);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.agentSource, original);
    assert.equal(result.hotfixSource, correction);
});

test("Combined source cannot bypass the Agent execution guard", () => {
    const source = agentBatch("~~:echo forbidden") + "\n" + hotfixBatch("~~:help");

    const result = agent.parse(source);

    assert.equal(result.ok, false);
    assert.equal(result.code, "AGENT_HOTFIX_PRESENT");
});

test("Standalone Hotfix cannot execute through the Agent parser", () => {
    const result = agent.parse(hotfixBatch("~~:echo forbidden"));

    assert.equal(result.ok, false);
    assert.equal(result.code, "AGENT_HOTFIX_PRESENT");
});

test("Agent invalidation retains precedence over Hotfix extraction", () => {
    const source = agentBatch("~~:echo forbidden") + "\n"
        + invalidation + "\n" + hotfixBatch("~~:help");

    assert.equal(agent.parse(source).code, "AGENT_INVALIDATED");
});

test("Hotfix extraction refuses overlapping and duplicate boundaries", () => {
    const sources = [
        [agentStart, hotfixStart, agentEnd, hotfixEnd].join("\n"),
        [hotfixStart, agentStart, agentEnd, hotfixEnd].join("\n"),
        agentBatch("~~:echo original") + "\n" + hotfixBatch() + "\n" + hotfixBatch(),
        agentBatch() + "\n" + agentBatch() + "\n" + hotfixBatch(),
        hotfixBatch() + "\n" + agentBatch()
    ];

    for (const source of sources) {
        const result = extractHotfix(source);

        assert.equal(result.ok, false, source);
        assert.equal(result.cleanedInput, source);
        assert.equal(agent.parse(source).ok, false);
    }
});

test("Incomplete Hotfix envelopes cannot be silently ignored", () => {
    const original = agentBatch("~~:echo original");

    for (const suffix of [hotfixStart, hotfixEnd, hotfixStart + "\n~~:help"]) {
        const source = original + "\n" + suffix;

        assert.equal(extractHotfix(source).ok, false);
        assert.equal(agent.parse(source).ok, false);
    }
});

test("Unclosed fences that hide Hotfix boundaries refuse extraction", () => {
    const source = agentBatch("~~:echo original") + "\n"
        + fence + "\n" + hotfixBatch("~~:help");

    const result = extractHotfix(source);

    assert.equal(result.ok, false);
    assert.equal(result.cleanedInput, source);
    assert.equal(agent.parse(source).ok, false);
});

test("Source after Hotfix is never silently discarded", () => {
    const original = agentBatch("~~:echo original") + "\n";
    const correction = hotfixBatch("~~:help");

    for (const suffix of ["unrelated text", invalidation]) {
        const source = original + correction + "\n" + suffix;

        const result = extractHotfix(source);

        assert.equal(result.ok, false);
        assert.equal(result.cleanedInput, source);
    }
});

test("Extraction does not silently discard malformed Hotfix invocations", () => {
    const original = agentBatch("~~:echo original") + "\n";
    const correction = hotfixBatch("~~:nonexistent-tool");

    const result = extractHotfix(original + correction);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.hotfixSource, correction);
    assert.equal(hotfix.parse(result.hotfixSource).ok, false);
});