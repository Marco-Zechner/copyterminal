const test = require("node:test");
const assert = require("node:assert/strict");
const Prism = require("prismjs");

const { tokenize } = require("../ui/syntax-highlight");

const {
    getReplacementRanges, highlightReplacement, flattenTokens, getReplacementDecorationParts,
    projectSources, projectTokens, partitionAgentTokens, applyAgentFocus
} = require("../ui/highlight-projection");

function changedText(text, ranges) {
    return ranges.map(range => text.slice(range.start, range.end));
}

function changes(before, after) {
    const ranges = getReplacementRanges(before, after);

    assert.ok(ranges, "Expected comparison within limits");

    return {
        before: changedText(before, ranges.before),
        after: changedText(after, ranges.after)
    };
}

function collect(tokens, type) {
    if (typeof tokens === "string") return [];
    if (Array.isArray(tokens)) return tokens.flatMap(token => collect(token, type));
    if (tokens.type === type) return [flattenTokens(tokens)];

    return collect(tokens.content, type);
}

function rawReplacement(before, after, header = "~~:replace path=example.js") {
    const fence = String.fromCharCode(96).repeat(3);

    return [
        "@agent-start", header,
        fence, before, fence,
        fence, after, fence,
        "@agent-end"
    ].join("\n");
}

function decorationParts(source, start = 0, end = source.length) {
    return getReplacementDecorationParts(source, start, end)
        .map(part => [source.slice(part.start, part.end), part.kind]);
}

test("full-section decoration separates indentation and blank lines", () => {
    assert.deepEqual(decorationParts("    old\n\n    next"), [
        ["    ", "indent"],
        ["old\n", null],
        ["\n", "line-break"],
        ["    ", "indent"],
        ["next", null]
    ]);
});

test("actual indentation-only edits are not classified as incidental", () => {
    assert.deepEqual(decorationParts("    const value = 42;", 0, 4), [
        ["    ", null]
    ]);

    assert.deepEqual(decorationParts("\t\treturn value;", 0, 2), [
        ["\t\t", null]
    ]);
});

test("changes inside statements retain ordinary whitespace decoration", () => {
    assert.deepEqual(decorationParts("const value = 42;", 5, 6), [
        [" ", null]
    ]);

    assert.deepEqual(decorationParts("    const value = 42;", 4, 9), [
        ["const", null]
    ]);
});

test("consecutive empty lines each retain their own marker", () => {
    assert.deepEqual(decorationParts("first\n\n\nlast"), [
        ["first\n", null],
        ["\n", "line-break"],
        ["\n", "line-break"],
        ["last", null]
    ]);
});

test("whitespace-only lines and CRLF retain exact source", () => {
    assert.deepEqual(decorationParts("old\r\n  \r\n\tnew"), [
        ["old\r\n", null],
        ["  \r\n", "line-break"],
        ["\t", "indent"],
        ["new", null]
    ]);
});

test("standalone line-ending edits receive visible markers", () => {
    assert.deepEqual(decorationParts("value\r\n", 5, 7), [
        ["\r\n", "line-break"]
    ]);

    assert.deepEqual(decorationParts("value\r\n", 6, 7), [
        ["\n", "line-break"]
    ]);

    assert.deepEqual(decorationParts("\n", 0, 1), [
        ["\n", "line-break"]
    ]);
});

test("identical replacements have no highlighted ranges", () => {
    assert.deepEqual(changes("const value = 42;", "const value = 42;"), {
        before: [], after: []
    });

    assert.deepEqual(changes("", ""), { before: [], after: [] });
});

test("unrelated numbers are highlighted as complete items", () => {
    assert.deepEqual(changes("const limit = 100;", "const limit = 250;"), {
        before: ["100"], after: ["250"]
    });
});

test("unrelated identifiers do not match scattered internal letters", () => {
    assert.deepEqual(changes("const obsolete = 1;", "const timeout = 1;"), {
        before: ["obsolete"], after: ["timeout"]
    });
});

test("unrelated boolean literals are highlighted completely", () => {
    assert.deepEqual(changes("const enabled = false;", "const enabled = true;"), {
        before: ["false"], after: ["true"]
    });
});

test("genuine partial identifier additions retain their unchanged prefix", () => {
    assert.deepEqual(changes("getValue()", "getValues()"), {
        before: [], after: ["s"]
    });
});

test("genuine partial identifier removals retain their unchanged prefix", () => {
    assert.deepEqual(changes("getValues()", "getValue()"), {
        before: ["s"], after: []
    });
});

test("partial identifier renames retain a substantial shared suffix", () => {
    assert.deepEqual(changes("oldName", "newName"), {
        before: ["old"], after: ["new"]
    });
});

test("partial changes within words retain both unchanged edges", () => {
    assert.deepEqual(changes("value123", "value124"), {
        before: ["3"], after: ["4"]
    });

    assert.deepEqual(changes("getOldValue", "getNewValue"), {
        before: ["Old"], after: ["New"]
    });
});

test("unchanged punctuation and surrounding whitespace remain unhighlighted", () => {
    assert.deepEqual(changes('const name = "obsolete";', 'const name = "timeout";'), {
        before: ["obsolete"], after: ["timeout"]
    });
});

test("Unicode identifiers retain substantial shared prefixes", () => {
    assert.deepEqual(changes("größeAlt", "größeNeu"), {
        before: ["Alt"], after: ["Neu"]
    });
});

test("long unrelated words are compared without a character-level matrix", () => {
    const before = "a".repeat(2000);
    const after = "b".repeat(2000);

    assert.deepEqual(changes(before, after), {
        before: [before], after: [after]
    });
});

test("inserted lines do not highlight unchanged following lines", () => {
    assert.deepEqual(changes("first\nlast", "first\ninserted\nlast"), {
        before: [], after: ["inserted\n"]
    });
});

test("removed lines do not highlight unchanged following lines", () => {
    assert.deepEqual(changes("first\nremoved\nlast", "first\nlast"), {
        before: ["removed\n"], after: []
    });
});

test("separate modifications keep shared intermediate text unchanged", () => {
    assert.deepEqual(changes("a = 1; b = 2;", "a = 3; b = 4;"), {
        before: ["1", "2"], after: ["3", "4"]
    });
});

test("substantially rewritten statements highlight the complete line", () => {
    const before = "    const previous = calculate(input);";
    const after = "    const updated = generate(output);";

    assert.deepEqual(changes(before, after), {
        before: [before], after: [after]
    });
});

test("words from different statements are never matched across changed lines", () => {
    const before = [
        "const first = 100;",
        "return calculate(total);"
    ].join("\n");

    const after = [
        "return calculate(other);",
        "const second = 250;"
    ].join("\n");

    assert.deepEqual(changes(before, after), {
        before: [before], after: [after]
    });
});

test("small independent edits on consecutive lines retain word precision", () => {
    assert.deepEqual(changes(
        "const limit = 100;\nconst enabled = false;",
        "const limit = 250;\nconst enabled = true;"
    ), {
        before: ["100", "false"], after: ["250", "true"]
    });
});

test("unequal rewritten sections are highlighted as complete regions", () => {
    const before = [
        "begin();",
        '    await check("Previous behavior");',
        "    runButton.click();",
        "    assert(success);",
        "finish();"
    ].join("\n");

    const after = [
        "begin();",
        '    await check("History restoration");',
        "    const snapshot = capture();",
        "    const mode = getMode();",
        "    loadHistory(mode);",
        "    verifySnapshot(snapshot);",
        "    restoreState();",
        "finish();"
    ].join("\n");

    assert.deepEqual(changes(before, after), {
        before: [before.slice("begin();\n".length, -"\nfinish();".length + 1)],
        after: [after.slice("begin();\n".length, -"\nfinish();".length + 1)]
    });
});

test("isolated blank lines and braces do not fragment unrelated sections", () => {
    const oldSection = [
        "    startLegacy();",
        "    }",
        "",
        "    return oldResult;"
    ].join("\n") + "\n";

    const newSection = [
        "    initializeWorkspace();",
        "    }",
        "",
        "    restoreHistory();",
        "    verifyFragments();"
    ].join("\n") + "\n";

    assert.deepEqual(changes(
        "begin();\n" + oldSection + "finish();",
        "begin();\n" + newSection + "finish();"
    ), {
        before: [oldSection], after: [newSection]
    });
});

test("meaningful unchanged lines still separate independent rewritten sections", () => {
    const before = [
        "    previousAction();",
        "    preserveThisStatement();",
        "    oldCleanup();"
    ].join("\n");

    const after = [
        "    initializeWorkspace();",
        "    restoreHistory();",
        "    preserveThisStatement();",
        "    finishVerification();"
    ].join("\n");

    assert.deepEqual(changes(before, after), {
        before: ["    previousAction();\n", "    oldCleanup();"],
        after: ["    initializeWorkspace();\n    restoreHistory();\n", "    finishVerification();"]
    });
});

test("appending lines preserves an existing final line without a trailing newline", () => {
    assert.deepEqual(changes(
        "const timeout = 5000;",
        "const timeout = 5000;\nconst retries = 3;\nconst enabled = true;"
    ), {
        before: [],
        after: ["const retries = 3;\nconst enabled = true;"]
    });
});

test("removing trailing lines preserves the newly final unchanged line", () => {
    assert.deepEqual(changes(
        "const timeout = 5000;\nconst retries = 3;\nconst enabled = true;",
        "const timeout = 5000;"
    ), {
        before: ["const retries = 3;\nconst enabled = true;"],
        after: []
    });
});

test("similar statements retain fine differences inside an expanding rewrite", () => {
    const before = [
        "function process() {",
        "    const previous = calculate(input);",
        "    const limit = 100;",
        "    runLegacyProcess();",
        "    return oldResult;",
        "}"
    ].join("\n");

    const after = [
        "function process() {",
        "    const updated = generate(output);",
        "    const limit = 250;",
        "    initializeWorkspace();",
        "    restoreHistory();",
        "    verifyFragments();",
        "    return newResult;",
        "}"
    ].join("\n");

    assert.deepEqual(changes(before, after), {
        before: [
            "    const previous = calculate(input);\n",
            "100",
            "    runLegacyProcess();\n",
            "old"
        ],
        after: [
            "    const updated = generate(output);\n",
            "250",
            "    initializeWorkspace();\n    restoreHistory();\n    verifyFragments();\n",
            "new"
        ]
    });
});

test("a remaining partial statement can align after another statement is removed", () => {
    const before = [
        'const obsolete = "remove me";',
        "const legacyMode = true;",
        "const debugOutput = false;"
    ].join("\n");

    const after = [
        'const obsolete = "remove me";',
        "const debugOutput"
    ].join("\n");

    assert.deepEqual(changes(before, after), {
        before: ["const legacyMode = true;\n", " = false;"],
        after: []
    });
});

test("numeric changes highlight complete values despite shared digits", () => {
    assert.deepEqual(changes(
        "const timeout = 1000;",
        "const timeout = 5000;"
    ), {
        before: ["1000"], after: ["5000"]
    });

    assert.deepEqual(changes("12345", "12346"), {
        before: ["12345"], after: ["12346"]
    });
});

test("actual line ending edits remain represented in replacement ranges", () => {
    assert.deepEqual(changes("same", "same\n"), {
        before: [], after: ["\n"]
    });

    assert.deepEqual(changes("first\r\nlast", "first\nlast"), {
        before: ["\r\n"], after: ["\n"]
    });
});

test("empty replacement sides highlight only existing changed content", () => {
    assert.deepEqual(changes("removed", ""), {
        before: ["removed"], after: []
    });

    assert.deepEqual(changes("", "inserted"), {
        before: [], after: ["inserted"]
    });
});

test("Unicode comparisons do not split surrogate pairs", () => {
    assert.deepEqual(changes("a😀b", "a😁b"), {
        before: ["😀"], after: ["😁"]
    });
});

test("comparison preserves original syntax token content", () => {
    const before = Prism.tokenize("const limit = 100;", Prism.languages.javascript);
    const after = Prism.tokenize("const limit = 250;", Prism.languages.javascript);

    const compared = highlightReplacement(before, after);

    assert.equal(flattenTokens(compared.before), "const limit = 100;");
    assert.equal(flattenTokens(compared.after), "const limit = 250;");

    assert.deepEqual(collect(compared.before, "replace-removed"), ["100"]);
    assert.deepEqual(collect(compared.after, "replace-added"), ["250"]);

    assert.equal(collect(compared.before, "keyword").join(""), "const");
    assert.equal(collect(compared.after, "number").join(""), "250");
});

test("Raw Agent replacement highlights paired payloads", () => {
    const source = rawReplacement("const value = 1;", "const value = 2;");
    const tokens = tokenize(source, "agent", Prism);

    assert.equal(flattenTokens(tokens), source);
    assert.deepEqual(collect(tokens, "replace-removed"), ["1"]);
    assert.deepEqual(collect(tokens, "replace-added"), ["2"]);
});

test("structural final newlines are not compared as replacement content", () => {
    const compared = highlightReplacement(["old\r\n"], ["new\n"], true);

    assert.deepEqual(collect(compared.before, "replace-removed"), ["old"]);
    assert.deepEqual(collect(compared.after, "replace-added"), ["new"]);

    assert.equal(flattenTokens(compared.before), "old\r\n");
    assert.equal(flattenTokens(compared.after), "new\n");
});

test("an unfinished second payload retains normal highlighting", () => {
    const fence = String.fromCharCode(96).repeat(3);
    const source = [
        "@agent-start", "~~:replace path=example.js",
        fence, "const value = 1;", fence,
        fence, "const value = 2;"
    ].join("\n");

    const tokens = tokenize(source, "agent", Prism);

    assert.equal(flattenTokens(tokens), source);
    assert.deepEqual(collect(tokens, "replace-removed"), []);
    assert.deepEqual(collect(tokens, "replace-added"), []);
});

test("independent write payloads are never compared as replacements", () => {
    const fence = String.fromCharCode(96).repeat(3);
    const source = [
        "@agent-start",
        "~~:write path=first.js", fence, "const value = 1;", fence,
        "~~:write path=second.js", fence, "const value = 2;", fence,
        "@agent-end"
    ].join("\n");

    const tokens = tokenize(source, "agent", Prism);

    assert.deepEqual(collect(tokens, "replace-removed"), []);
    assert.deepEqual(collect(tokens, "replace-added"), []);
});

test("replacement comparison survives cross-region and focus projections", () => {
    const fence = String.fromCharCode(96).repeat(3);

    const document = projectSources({
        prefix: ["@agent-start", "~~:replace path=example.js", fence, "const value = 1;"].join("\n"),
        raw: [fence, fence, "const value = 2;"].join("\n"),
        suffix: [fence, "@agent-end"].join("\n")
    });

    const tokens = tokenize(document.text, "agent", Prism);
    const focused = applyAgentFocus(partitionAgentTokens(tokens));
    const projected = projectTokens(document, focused);

    assert.deepEqual(collect(projected.prefix.tokens, "replace-removed"), ["1"]);
    assert.deepEqual(collect(projected.raw.tokens, "replace-added"), ["2"]);

    for (const [key, region] of Object.entries(document.regions)) {
        assert.equal(flattenTokens(projected[key].tokens), region.text);
    }
});

test("expensive comparisons fall back without changing syntax tokens", () => {
    const before = "alpha ".repeat(1100);
    const after = "beta ".repeat(1100);

    assert.equal(getReplacementRanges(before, after), null);

    const oldTokens = [before];
    const newTokens = [after];

    const compared = highlightReplacement(oldTokens, newTokens);

    assert.equal(compared.before, oldTokens);
    assert.equal(compared.after, newTokens);
});