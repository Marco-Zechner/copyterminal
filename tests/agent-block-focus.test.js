const test = require("node:test");
const assert = require("node:assert/strict");
const Prism = require("prismjs");
const loadLanguages = require("prismjs/components/");
const { tokenize } = require("../ui/syntax-highlight");

const {
    partitionAgentTokens, getFocusedBlock, applyAgentFocus,
    projectSources, projectTokens, flattenTokens
} = require("../ui/highlight-projection");

loadLanguages(["powershell", "json", "diff"]);

const fence = "`".repeat(3);
const longerFence = "`".repeat(4);

function prepare(source) {
    const tokens = tokenize(source, "agent", Prism);
    assert.ok(tokens, "Expected Agent tokens");

    const segments = partitionAgentTokens(tokens);
    assert.equal(segments.map(segment => flattenTokens(segment.tokens)).join(""), source);

    return segments;
}

const source = [
    "@agent-start",
    "~~:pwsh",
    fence + "powershell",
    "$value = 42",
    fence,
    "~~:write path=example.json",
    fence,
    '{"enabled": true}',
    fence,
    "@agent-end"
].join("\n");

test("Agent token segments identify independent codeblocks", () => {
    const segments = prepare(source);
    const blocks = segments.filter(segment => segment.block);

    assert.equal(blocks.length, 2);
    assert.equal(flattenTokens(blocks[0].tokens),
        [fence + "powershell", "$value = 42", fence].join("\n"));
    assert.equal(flattenTokens(blocks[1].tokens),
        [fence, '{"enabled": true}', fence].join("\n"));
});

test("unfocused blocks are dimmed without changing Agent headers", () => {
    const segments = prepare(source);
    const tokens = applyAgentFocus(segments);
    const dimmed = tokens.filter(token => token?.type === "agent-focus-dim");

    assert.equal(dimmed.length, 2);
    assert.ok(flattenTokens(dimmed[0]).includes("$value = 42"));
    assert.ok(flattenTokens(dimmed[1]).includes('"enabled"'));
    assert.equal(flattenTokens(tokens), source);
});

test("a focused payload keeps its original colors while outside content dims", () => {
    const segments = prepare(source);
    const focused = getFocusedBlock(segments, source.indexOf("$value"));

    assert.notEqual(focused, null);

    const tokens = applyAgentFocus(segments, focused);
    const dimmed = tokens.filter(token => token?.type === "agent-focus-dim");
    const dimmedText = dimmed.map(flattenTokens).join("");

    assert.ok(dimmedText.includes("@agent-start"));
    assert.ok(dimmedText.includes('"enabled"'));
    assert.ok(!dimmedText.includes("$value = 42"));
    assert.equal(flattenTokens(tokens), source);
});

test("moving between blocks changes the focused segment", () => {
    const segments = prepare(source);
    const first = getFocusedBlock(segments, source.indexOf("$value"));
    const second = getFocusedBlock(segments, source.indexOf('"enabled"'));

    assert.notEqual(first, null);
    assert.notEqual(second, null);
    assert.notEqual(first, second);
    assert.equal(getFocusedBlock(segments, 0), null);
});

test("selection must remain within one block to activate it", () => {
    const segments = prepare(source);
    const start = source.indexOf("$value");

    assert.notEqual(getFocusedBlock(segments, start, start + 6), null);
    assert.equal(getFocusedBlock(segments, start, source.indexOf('"enabled"')), null);
    assert.equal(getFocusedBlock(segments, -1), null);
});

test("longer fences preserve nested literal examples inside one block", () => {
    const nested = [
        "@agent-start",
        "~~:write path=example.txt",
        longerFence,
        fence + "javascript",
        "const value = 42;",
        fence,
        "@agent-end",
        longerFence,
        "@agent-end"
    ].join("\n");

    const segments = prepare(nested);

    assert.equal(segments.filter(segment => segment.block).length, 1);
    assert.notEqual(getFocusedBlock(segments, nested.indexOf("const")), null);
});

test("unfinished and empty fenced payloads can receive focus", () => {
    const unfinished = [
        "@agent-start", "~~:pwsh", fence, "$value ="
    ].join("\n");

    const incomplete = prepare(unfinished);

    assert.notEqual(getFocusedBlock(incomplete, unfinished.length), null);

    const empty = [
        "@agent-start", "~~:pwsh", fence, fence, "@agent-end"
    ].join("\n");

    const segments = prepare(empty);
    const block = segments.find(segment => segment.block);

    assert.ok(block);
    assert.notEqual(getFocusedBlock(segments, block.start + 3), null);
});

test("standalone fenced examples retain independent focus regions", () => {
    const example = [
        fence + "json", '{"example": true}', fence,
        "@agent-start", "~~:echo hello", "@agent-end"
    ].join("\n");

    const segments = prepare(example);

    assert.equal(segments.filter(segment => segment.block).length, 1);
    assert.notEqual(getFocusedBlock(segments, example.indexOf('"example"')), null);
});

const replacementSource = [
    "@agent-start",
    "~~:replace path=example.js",
    fence, "oldValue", fence,
    fence, "newValue", fence,
    "~~:replace path=second.js",
    fence, "secondOld", fence,
    fence, "secondNew", fence,
    "~~:write path=third.js",
    fence, "unrelatedValue", fence,
    "@agent-end"
].join("\n");

function dimmedText(segments, focused) {
    return applyAgentFocus(segments, focused)
        .filter(token => token?.type === "agent-focus-dim")
        .map(flattenTokens).join("");
}

test("both replacement payloads share a stable focus group", () => {
    const segments = prepare(replacementSource);
    const before = getFocusedBlock(segments, replacementSource.indexOf("oldValue"));
    const after = getFocusedBlock(segments, replacementSource.indexOf("newValue"));

    assert.notEqual(before, null);
    assert.equal(before, after);

    const dimmed = dimmedText(segments, before);

    assert.ok(!dimmed.includes("oldValue"));
    assert.ok(!dimmed.includes("newValue"));
    assert.ok(dimmed.includes("@agent-start"));
    assert.ok(dimmed.includes("secondOld"));
    assert.ok(dimmed.includes("secondNew"));
    assert.ok(dimmed.includes("unrelatedValue"));
    assert.equal(flattenTokens(applyAgentFocus(segments, before)), replacementSource);
});

test("separate replacement invocations never share focus", () => {
    const segments = prepare(replacementSource);
    const first = getFocusedBlock(segments, replacementSource.indexOf("oldValue"));
    const second = getFocusedBlock(segments, replacementSource.indexOf("secondOld"));

    assert.notEqual(second, null);
    assert.notEqual(first, second);
    assert.equal(second, getFocusedBlock(segments, replacementSource.indexOf("secondNew")));

    const dimmed = dimmedText(segments, second);

    assert.ok(dimmed.includes("oldValue"));
    assert.ok(dimmed.includes("newValue"));
    assert.ok(!dimmed.includes("secondOld"));
    assert.ok(!dimmed.includes("secondNew"));
    assert.ok(dimmed.includes("unrelatedValue"));
});

test("empty replacement payloads participate in their focus group", () => {
    const source = [
        "@agent-start", "~~:replace path=example.txt",
        fence, "removedValue", fence,
        fence, fence, "@agent-end"
    ].join("\n");

    const segments = prepare(source);
    const blocks = segments.filter(segment => segment.block);

    assert.equal(blocks.length, 2);
    assert.equal(getFocusedBlock(segments, blocks[0].start),
        getFocusedBlock(segments, blocks[1].start));

    const focused = getFocusedBlock(segments, blocks[1].start);
    assert.notEqual(focused, null);
    assert.ok(!dimmedText(segments, focused).includes("removedValue"));
});

test("unfinished replacement payloads share focus with the completed payload", () => {
    const source = [
        "@agent-start", "~~:replace path=example.txt",
        fence, "oldValue", fence,
        fence, "unfinishedValue"
    ].join("\n");

    const segments = prepare(source);
    const focused = getFocusedBlock(segments, source.length);

    assert.notEqual(focused, null);
    assert.ok(!dimmedText(segments, focused).includes("oldValue"));
    assert.ok(!dimmedText(segments, focused).includes("unfinishedValue"));
    assert.equal(flattenTokens(applyAgentFocus(segments, focused)), source);
});

test("replacement focus groups span independent editor regions", () => {
    const document = projectSources({
        prefix: ["@agent-start", "~~:replace path=example.txt", fence, "oldValue", fence].join("\n"),
        raw: [fence, "newValue"].join("\n"),
        suffix: [fence, "@agent-end"].join("\n")
    });

    const segments = prepare(document.text);
    const focused = getFocusedBlock(segments, document.text.indexOf("newValue"));
    const dimmed = dimmedText(segments, focused);

    assert.notEqual(focused, null);
    assert.ok(!dimmed.includes("oldValue"));
    assert.ok(!dimmed.includes("newValue"));

    const projected = projectTokens(document, applyAgentFocus(segments, focused));

    for (const [key, region] of Object.entries(document.regions)) {
        assert.equal(flattenTokens(projected[key].tokens), region.text);
    }
});

test("cross-region focus projections preserve each native textarea source", () => {
    const document = projectSources({
        prefix: ["@agent-start", "~~:pwsh", fence].join("\n"),
        raw: "$value = 42",
        suffix: [fence, "@agent-end"].join("\n")
    });

    const segments = prepare(document.text);
    const focused = getFocusedBlock(segments, document.regions.raw.viewStart);

    assert.notEqual(focused, null);

    const projected = projectTokens(document, applyAgentFocus(segments, focused));

    for (const [key, region] of Object.entries(document.regions)) {
        assert.equal(flattenTokens(projected[key].tokens), region.text);
    }
});