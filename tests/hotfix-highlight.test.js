const test = require("node:test");
const assert = require("node:assert/strict");

const { tokenizeAgent } = require("../ui/agent-highlight");
const { tokenize } = require("../ui/syntax-highlight");
const { flattenTokens } = require("../ui/highlight-projection");

function collect(tokens, type) {
    const matches = [];

    function visit(value) {
        if (Array.isArray(value)) {
            value.forEach(visit);
        } else if (value && typeof value === "object") {
            if (value.type === type) matches.push(flattenTokens(value.content));

            visit(value.content);
        }
    }

    visit(tokens);

    return matches;
}

function verify(source, mode = "hotfix") {
    const tokens = tokenizeAgent(source, null, mode);

    assert.equal(flattenTokens(tokens), source,
        "Highlighting changed original source");

    return tokens;
}

test("Hotfix recognizes its own protocol boundaries and tool invocations", () => {
    const source = [
        "@hotfix-start",
        '~~:read path="agent-input"',
        '~~:section title="Inspect"',
        "~~:echo message",
        "@hotfix-end"
    ].join("\r\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-boundary"),
        ["@hotfix-start", "@hotfix-end"]);

    assert.deepEqual(collect(tokens, "agent-tool"),
        ["~~:read", "~~:echo"]);

    assert.deepEqual(collect(tokens, "agent-directive"),
        ["~~:section"]);
});

test("Agent boundaries cannot activate Hotfix highlighting", () => {
    const source = [
        "@agent-start",
        "~~:echo inactive Agent invocation",
        "@agent-end"
    ].join("\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-boundary"), []);
    assert.deepEqual(collect(tokens, "agent-tool"), []);
});

test("Hotfix boundaries cannot activate Agent highlighting", () => {
    const source = [
        "@hotfix-start",
        "~~:echo inactive Hotfix invocation",
        "@hotfix-end"
    ].join("\n");

    const tokens = verify(source, "agent");

    assert.deepEqual(collect(tokens, "agent-boundary"), []);
    assert.deepEqual(collect(tokens, "agent-tool"), []);
});

test("Hotfix recognizes escaped structural boundaries", () => {
    const source = [
        "\\@hotfix-start",
        "~~:echo escaped boundary",
        "\\@hotfix-end"
    ].join("\n");

    const tokens = verify(source);

    assert.equal(collect(tokens, "agent-boundary").length, 2);
    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:echo"]);
});

test("Hotfix preserves transport-escaped source characters", () => {
    const source = [
        "@hotfix-start",
        "~~:echo transport",
        "@hotfix-end"
    ].map(line => line + "\\").join("\r\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-boundary"),
        ["@hotfix-start", "@hotfix-end"]);

    assert.equal(collect(tokens, "agent-transport").length, 3);
    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:echo"]);
});

test("Fenced Hotfix replacement contents remain literal protocol text", () => {
    const source = [
        "@hotfix-start",
        '~~:replace path="agent-input"',
        "````",
        "@agent-start",
        "~~:echo old",
        "@hotfix-end",
        "````",
        "````",
        "@agent-end",
        "~~:echo new",
        "@hotfix-start",
        "````",
        "@hotfix-end"
    ].join("\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-boundary"),
        ["@hotfix-start", "@hotfix-end"]);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:replace"]);

    assert.equal(collect(tokens, "replace-payload").length, 2);
});

test("Agent invalidation markers are not Hotfix invalidation decorations", () => {
    const marker = "@~~:" + "invalid";

    const source = [
        "@hotfix-start",
        '~~:replace path="agent-input"',
        "```",
        marker,
        "```",
        "```",
        "",
        "```",
        "@hotfix-end"
    ].join("\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-invalid"), [],
        "Hotfix must not decorate Agent invalidation markers as invalidation");

    const agent = verify(source.replace("@hotfix-start", "@agent-start")
        .replace("@hotfix-end", "@agent-end"), "agent");

    assert.equal(collect(agent, "agent-invalid").join(""), marker,
        "Agent invalidation highlighting must cover the complete marker");
});

test("Hotfix language dispatch preserves exact mixed-ending source", () => {
    const source = "@hotfix-start\r\n~~:echo test\n@hotfix-end\r";

    const tokens = tokenize(source, "hotfix", null);

    assert.equal(flattenTokens(tokens), source);
    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:echo"]);
});

test("Incomplete Hotfix fences do not activate embedded invocations", () => {
    const source = [
        "@hotfix-start",
        '~~:replace path="agent-input"',
        "```",
        "~~:echo literal",
        "@hotfix-end"
    ].join("\n");

    const tokens = verify(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:replace"]);
    assert.deepEqual(collect(tokens, "agent-boundary"), ["@hotfix-start"]);
});

test("Invalid highlighting modes are rejected explicitly", () => {
    assert.throws(() => tokenizeAgent("", null, "unknown"),
        /Unknown syntax protocol/);
});