const test = require("node:test");
const assert = require("node:assert/strict");
const hotfix = require("../agent/hotfix/parser");
const agent = require("../agent");

const start = "@hotfix-" + "start";
const end = "@hotfix-" + "end";
const agentStart = "@agent-" + "start";
const agentEnd = "@agent-" + "end";
const invalidation = "@" + "~~:invalid";
const fence = "`".repeat(3);

function batch(...lines) {
    return [start, ...lines, end].join("\n");
}

test("Hotfix supports its restricted document operations", () => {
    const source = batch(
        '~~:read path="agent-input"',
        '~~:search path="agent-input" query="hello"',
        '~~:replace path="agent-input" count=0 expected=1',
        fence, "old", fence, fence, "new", fence,
        '~~:overwrite-lines path="agent-input" start=0 endExclude=1',
        fence, "replacement", fence,
        '~~:patch path="agent-input" dryRun=true',
        fence, "@@ -1 +1 @@", "-old", "+new", fence,
        "~~:echo message",
        "~~:help",
        '~~:section title="Verification" error=continue-next-tool'
    );

    const result = hotfix.parse(source);

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.modules.map(item => item.type), [
        "text", "read", "search", "replace", "overwrite-lines",
        "patch", "echo", "help", "section", "text"
    ]);
    assert.equal(result.cleanedInput, source);
});

test("Hotfix preserves literal Agent and Hotfix markers in fenced payloads", () => {
    const source = batch(
        '~~:replace path="agent-input"',
        fence, agentStart, invalidation, agentEnd, fence,
        fence, start, end, fence
    );

    const result = hotfix.parse(source);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.modules[1].oldContent, [agentStart, invalidation, agentEnd].join("\n"));
    assert.equal(result.modules[1].newContent, [start, end].join("\n"));
});

test("Agent invalidation remains unconditional", () => {
    const source = [
        agentStart, "~~:echo example", agentEnd, invalidation
    ].join("\n");

    const result = agent.parse(source);

    assert.equal(result.ok, false);
    assert.equal(result.code, "AGENT_INVALIDATED");
});

for (const invocation of [
    "~~:exec Get-ChildItem",
    "~~:git status",
    "~~:pwsh",
    '~~:write path="agent-input"',
    '~~:delete path="agent-input"',
    '~~:copy-file path="agent-input"',
    '~~:switch-root "C:/example"',
    '~~:verify-root "C:/example"',
    "~~:allowed-roots",
    '~~:tree path="."'
]) {
    test(`Hotfix rejects unsupported invocation: ${invocation}`, () => {
        assert.equal(hotfix.parse(batch(invocation)).ok, false);
    });
}

for (const path of ["../agent-input", "./agent-input", "C:/agent-input", "Agent-input", "agent-input.txt", ""]) {
    test(`Hotfix rejects noncanonical target ${JSON.stringify(path)}`, () => {
        assert.equal(hotfix.parse(batch(`~~:read path=${JSON.stringify(path)}`)).ok, false);
    });
}

test("Hotfix rejects missing paths and unsupported arguments", () => {
    for (const invocation of [
        "~~:read",
        '~~:read path="agent-input" other=true',
        '~~:search path="agent-input" query="x" all=true',
        '~~:search path="agent-input" query="x" depth=2',
        '~~:help path="agent-input"'
    ]) {
        assert.equal(hotfix.parse(batch(invocation)).ok, false, invocation);
    }
});

test("Hotfix rejects unknown body content", () => {
    assert.equal(hotfix.parse(batch("unrecognized content")).ok, false);
    assert.equal(hotfix.parse(batch(agentStart, agentEnd)).ok, false);
});

test("Hotfix rejects malformed and duplicate envelopes", () => {
    for (const source of [
        start,
        end,
        batch(start, "~~:echo example"),
        batch("~~:echo example", end),
        batch('~~:replace path="agent-input"', fence, "unclosed")
    ]) {
        assert.equal(hotfix.parse(source).ok, false);
    }
});

test("Standalone Hotfix rejects unrelated outer source", () => {
    assert.equal(hotfix.parse("prefix\n" + batch("~~:help")).ok, false);
    assert.equal(hotfix.parse(batch("~~:help") + "\nsuffix").ok, false);
});

test("Hotfix preserves mixed line endings and source offsets", () => {
    const source = " \r\n" + start + "\r\n" + '~~:read path="agent-input"' + "\n" + end + "\r";

    const result = hotfix.parse(source);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.cleanedInput, source);
    const read = result.modules[1];
    assert.equal(source.slice(read.sourceStart, read.sourceEnd), '~~:read path="agent-input"');
});

test("Agent and Hotfix envelopes are distinct", () => {
    assert.equal(agent.parse(batch("~~:echo example")).ok, false);
    assert.equal(hotfix.parse([agentStart, "~~:echo example", agentEnd].join("\n")).ok, false);
});