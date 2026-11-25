const test = require("node:test");
const assert = require("node:assert/strict");
const Prism = require("prismjs");
const loadLanguages = require("prismjs/components/");

const {
    projectSources, sliceTokens, flattenTokens,
    projectTokens, reconcileTokens
} = require("../ui/highlight-projection");

const { tokenize } = require("../ui/syntax-highlight");

loadLanguages(["powershell", "javascript", "json", "diff"]);

const fence = "`".repeat(3);

function collect(tokens, type) {
    if (typeof tokens === "string") return [];
    if (Array.isArray(tokens)) return tokens.flatMap(token => collect(token, type));

    return [
        ...(tokens.type === type ? [flattenTokens(tokens.content)] : []),
        ...collect(tokens.content, type)
    ];
}

test("source projections preserve exact fragments and normalized display ranges", () => {
    const parts = {
        prefix: "first\r\n",
        raw: "second\rthird\n",
        suffix: "last\r\n"
    };

    const document = projectSources(parts);

    assert.equal(document.source, parts.prefix + parts.raw + parts.suffix);
    assert.equal(document.text, "first\nsecond\nthird\nlast\n");

    for (const [key, region] of Object.entries(document.regions)) {
        assert.equal(document.source.slice(region.sourceStart, region.sourceEnd), parts[key]);
        assert.equal(document.text.slice(region.viewStart, region.viewEnd), region.text);
    }
});

test("CRLF crossing editor boundaries maps both native newline representations", () => {
    const document = projectSources({
        prefix: "first\r",
        raw: "\nsecond\r",
        suffix: "\nlast"
    });

    assert.equal(document.source, "first\r\nsecond\r\nlast");
    assert.equal(document.text, "first\nsecond\nlast");

    const projected = projectTokens(document, [document.text]);

    assert.equal(flattenTokens(projected.prefix.tokens), "first\n");
    assert.equal(flattenTokens(projected.raw.tokens), "\nsecond\n");
    assert.equal(flattenTokens(projected.suffix.tokens), "\nlast");
});

test("empty regions are skipped and nonempty regions receive virtual separators", () => {
    const document = projectSources({
        prefix: "const ",
        raw: "",
        suffix: "value = 42;"
    });

    assert.equal(document.source, "const \nvalue = 42;");
    assert.equal(document.regions.prefix.separatorBefore, "");
    assert.equal(document.regions.raw.separatorBefore, "");
    assert.equal(document.regions.suffix.separatorBefore, "\n");

    const projected = projectTokens(document, tokenize(document.text, "javascript", Prism));

    assert.equal(flattenTokens(projected.prefix.tokens), "const ");
    assert.equal(flattenTokens(projected.raw.tokens), "");
    assert.equal(flattenTokens(projected.suffix.tokens), "value = 42;");
    assert.deepEqual(collect(projected.prefix.tokens, "keyword"), ["const"]);
});

test("automatic separators preserve existing whitespace and line endings", () => {
    const cases = [
        { parts: ["prefix", "raw", "suffix"], source: "prefix\nraw\nsuffix" },
        { parts: ["prefix\r\n", "raw\r", "suffix"], source: "prefix\r\nraw\rsuffix" },
        { parts: ["prefix", "\nraw", "\r\nsuffix"], source: "prefix\nraw\r\nsuffix" },
        { parts: ["prefix\n", "\nraw\n", "\nsuffix"], source: "prefix\n\nraw\n\nsuffix" },
        { parts: ["", "", ""], source: "" },
        { parts: ["", "raw", ""], source: "raw" },
        { parts: ["prefix", "", "suffix"], source: "prefix\nsuffix" },
        { parts: ["", "", "suffix"], source: "suffix" },
        { parts: ["prefix", " ", "suffix"], source: "prefix\n \nsuffix" },
        { parts: ["prefix\r", "", "\nsuffix"], source: "prefix\r\nsuffix" },
        { parts: ["prefix", "raw\n\n", ""], source: "prefix\nraw\n\n" }
    ];

    for (const item of cases) {
        const parts = Object.fromEntries(
            ["prefix", "raw", "suffix"].map((key, i) => [key, item.parts[i]])
        );

        const document = projectSources(parts);

        assert.equal(document.source, item.source);
        assert.equal(document.text, item.source.replace(/\r\n|\r/g, "\n"));

        for (const [key, region] of Object.entries(document.regions)) {
            assert.equal(document.source.slice(region.sourceStart, region.sourceEnd), parts[key]);
            assert.equal(document.text.slice(region.viewStart, region.viewEnd), region.text);
        }

        const projected = projectTokens(document, [document.text]);

        for (const [key, region] of Object.entries(document.regions)) {
            assert.equal(flattenTokens(projected[key].tokens), region.text);
        }
    }
});

test("Agent markers need no manually entered region separators", () => {
    const parts = {
        prefix: "@agent-start",
        raw: "~~:echo hello",
        suffix: "@agent-end"
    };

    const document = projectSources(parts);

    assert.equal(document.source, "@agent-start\n~~:echo hello\n@agent-end");
    assert.equal(document.regions.raw.sourceStart, parts.prefix.length + 1);

    const projected = projectTokens(document, tokenize(document.text, "agent", Prism));

    assert.deepEqual(collect(projected.prefix.tokens, "agent-boundary"), ["@agent-start"]);
    assert.deepEqual(collect(projected.raw.tokens, "agent-tool"), ["~~:echo"]);
    assert.deepEqual(collect(projected.suffix.tokens, "agent-boundary"), ["@agent-end"]);

    assert.equal(flattenTokens(projected.raw.tokens), parts.raw);
});

test("nested token slices retain syntax types and aliases", () => {
    const tokens = [
        "a",
        {
            type: "string",
            alias: ["literal"],
            content: [
                '"',
                { type: "variable", content: "$value" },
                '"'
            ]
        },
        "z"
    ];

    const sliced = sliceTokens(tokens, 3, 7);

    assert.equal(flattenTokens(sliced), "valu");
    assert.deepEqual(collect(sliced, "variable"), ["valu"]);
    assert.deepEqual(sliced[0].alias, ["literal"]);
    assert.deepEqual(sliceTokens(tokens, 2, 2), []);
    assert.throws(() => sliceTokens(tokens, 0, 100), RangeError);
});

test("Agent markers in separate editors provide context to raw invocations", () => {
    const document = projectSources({
        prefix: "@agent-start\r\n",
        raw: [
            "~~:pwsh",
            fence,
            '$value = "Hello"',
            fence,
            "~~:git status --short",
            ""
        ].join("\n"),
        suffix: "@agent-end"
    });

    const projected = projectTokens(document, tokenize(document.text, "agent", Prism));

    assert.deepEqual(collect(projected.prefix.tokens, "agent-boundary"), ["@agent-start"]);
    assert.deepEqual(collect(projected.suffix.tokens, "agent-boundary"), ["@agent-end"]);
    assert.deepEqual(collect(projected.raw.tokens, "agent-tool"), ["~~:pwsh", "~~:git"]);
    assert.ok(collect(projected.raw.tokens, "variable").includes("$value"));
    assert.ok(collect(projected.raw.tokens, "parameter").includes("--short"));
});

test("fenced payloads retain language context across fragment boundaries", () => {
    const document = projectSources({
        prefix: [
            "@agent-start",
            "~~:write path=example.js",
            fence,
            "/* first",
            ""
        ].join("\n"),
        raw: "second */\nconst value = ",
        suffix: ["42;", fence, "@agent-end"].join("\n")
    });

    const projected = projectTokens(document, tokenize(document.text, "agent", Prism));

    assert.ok(collect(projected.prefix.tokens, "comment").includes("/* first\n"));
    assert.ok(collect(projected.raw.tokens, "comment").includes("second */"));
    assert.ok(collect(projected.raw.tokens, "keyword").includes("const"));
    assert.ok(collect(projected.suffix.tokens, "number").includes("42"));
});

test("Shell multiline syntax is shared across input regions", () => {
    const document = projectSources({
        prefix: "<# first\r\n",
        raw: "second\r\n",
        suffix: "#>\r\nWrite-Output 42"
    });

    const projected = projectTokens(document, tokenize(document.text, "powershell", Prism));

    assert.deepEqual(collect(projected.raw.tokens, "comment"), ["second\n"]);
    assert.ok(collect(projected.suffix.tokens, "comment").includes("#>"));
});

test("provisional highlighting retains unchanged tokens while inserting current text", () => {
    const previous = 'const value = "old";\n// comment';
    const next = 'const value = "updated";\n// comment';

    const tokens = tokenize(previous, "javascript", Prism);
    const provisional = reconcileTokens(previous, tokens, next);

    assert.equal(flattenTokens(provisional), next);
    assert.deepEqual(collect(provisional, "keyword"), ["const"]);
    assert.deepEqual(collect(provisional, "comment"), ["// comment"]);
    assert.ok(!flattenTokens(provisional).includes("old"));
});

test("provisional projections handle deletion insertion and full replacement", () => {
    const previous = 'const value = "Hello";';
    const tokens = tokenize(previous, "javascript", Prism);

    for (const next of [
        "",
        "unrelated text",
        previous + "\n// added",
        previous.slice(6),
        "/* added */\n" + previous,
        previous
    ]) {
        assert.equal(flattenTokens(reconcileTokens(previous, tokens, next)), next);
    }
});

test("projection rejects inconsistent token trees instead of displaying stale characters", () => {
    const document = projectSources({ prefix: "", raw: "original", suffix: "" });

    assert.throws(() => projectTokens(document, ["different"]), /does not match/);

    assert.throws(() => reconcileTokens("original", ["different"], "updated"),
        /do not match/);
});