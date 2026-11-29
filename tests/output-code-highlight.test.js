const test = require("node:test");
const assert = require("node:assert/strict");

const Prism = require("prismjs");

require("prismjs/components/prism-diff");

const { tokenizeOutput, tokenizeGitStatus } = require("../ui/output-highlight");
const { flattenTokens } = require("../ui/highlight-projection");

function code(text, language) {
    return [{ start: 0, end: text.length, kind: "code", language }];
}

function types(tokens) {
    if (typeof tokens === "string") return [];
    if (Array.isArray(tokens)) return tokens.flatMap(types);

    return [tokens.type, ...types(tokens.content)];
}

function tokenize(text, spans) {
    const result = tokenizeOutput(text, spans, Prism);

    assert.ok(result);
    assert.equal(flattenTokens(result), text);

    return result;
}

test("Authoritative read-tool output uses the existing JavaScript grammar", () => {
    const text = "const answer = 42;\r\nconsole.log(answer);\n";

    const tokens = tokenize(text, code(text, "file:js"));

    assert.ok(types(tokens).includes("keyword"));
    assert.ok(types(tokens).includes("number"));
});

test("Read-tool output preserves multiline source grammar context", () => {
    const text = "/* first line\r\nsecond line */\nconst x = 1;\n";

    const tokens = tokenize(text, code(text, "file:js"));
    const comment = tokens.find(item => item.type === "comment");

    assert.ok(comment);
    assert.equal(flattenTokens(comment), "/* first line\r\nsecond line */");
});

test("Unsupported file languages remain unchanged plain text", () => {
    const text = "Some arbitrary file format\n";

    assert.deepEqual(tokenize(text, code(text, "file:unknown")), [text]);
});

test("Invalid code metadata cannot request arbitrary grammars or CSS classes", () => {
    const text = "const x = 1;";

    assert.equal(tokenizeOutput(text, code(text, "javascript"), Prism), null);
    assert.equal(tokenizeOutput(text, code(text, "../example"), Prism), null);
    assert.equal(tokenizeOutput(text, code(text, null), Prism), null);
});

test("Timestamped structural Agent headers reuse the shared invocation tokenizer", () => {
    const text = '2026.11.29 03:35:10.123 ~~:read path="src/main.js"\r\n';

    const tokens = tokenize(text, [{
        start: 0, end: text.length, kind: "structural"
    }]);

    assert.ok(types(tokens).includes("agent-tool"));
    assert.ok(types(tokens).includes("agent-argument"));
    assert.ok(types(tokens).includes("output-metadata"));
});

test("Ordinary output resembling an invocation is not highlighted as one", () => {
    const text = '2026.11.29 03:35:10.123 ~~:read path="src/main.js"\r\n';

    assert.deepEqual(tokenize(text, []), [text]);
});

test("Git porcelain statuses distinguish added deleted modified and untracked files", () => {
    const text = "A  added.js\r\n D removed.js\n M modified.js\n?? new.js\n";

    const tokens = tokenize(text, code(text, "git-status"));

    assert.deepEqual(tokens.filter(item => typeof item !== "string")
        .map(item => [item.type, item.content]), [
        ["output-success", "A "],
        ["output-error", " D"],
        ["output-warning", " M"],
        ["output-warning", "??"]
    ]);
});

test("Long Git status output distinguishes headings and file status labels", () => {
    const text = [
        "On branch main",
        "Changes to be committed:",
        "\tnew file:   created.js",
        "\tdeleted:    removed.js",
        "\tmodified:   updated.js",
        "Untracked files:"
    ].join("\r\n");

    const tokens = tokenizeGitStatus(text);

    assert.equal(flattenTokens(tokens), text);
    assert.ok(types(tokens).includes("output-heading"));
    assert.ok(types(tokens).includes("output-success"));
    assert.ok(types(tokens).includes("output-error"));
    assert.ok(types(tokens).includes("output-warning"));
});

test("Git diff output uses the existing diff grammar", () => {
    const text = [
        "diff --git a/example.js b/example.js",
        "--- a/example.js",
        "+++ b/example.js",
        "@@ -1 +1 @@",
        "-const x = 1;",
        "+const x = 2;"
    ].join("\n");

    const tokens = tokenize(text, code(text, "git-diff"));

    assert.ok(types(tokens).some(type => type.startsWith("deleted")));
    assert.ok(types(tokens).some(type => type.startsWith("inserted")));
});

test("PowerShell warnings preceding a Git diff remain ordinary text", () => {
    const warning = [
        "git : warning: LF will be replaced by CRLF",
        "At command.ps1:1 char:1",
        "+ git diff -- example.js",
        "+ ~~~~~~~~~~~~~~~~~~~~~~",
        "    + CategoryInfo : NotSpecified",
        ""
    ].join("\r\n");

    const diff = [
        "diff --git a/example.js b/example.js",
        "--- a/example.js",
        "+++ b/example.js",
        "@@ -1 +1 @@",
        "-const x = 1;",
        "+const x = 2;"
    ].join("\r\n");

    const text = warning + diff;
    const tokens = tokenize(text, code(text, "git-diff"));

    assert.equal(tokens[0], warning);
    assert.ok(types(tokens).some(type => type.startsWith("deleted")));
    assert.ok(types(tokens).some(type => type.startsWith("inserted")));
    assert.equal(flattenTokens(tokens), text);
});

test("Git diff output containing only warnings remains plain text", () => {
    const text = [
        "git : warning: LF will be replaced by CRLF",
        "+ git diff -- example.js",
        "+ ~~~~~~~~~~~~~~~~~~~~~~"
    ].join("\r\n");

    assert.deepEqual(tokenize(text, code(text, "git-diff")), [text]);
});

test("ANSI-formatted Git output preserves its original foreground styling", () => {
    const text = "\x1b[32mA \x1b[0m example.js\n";

    const tokens = tokenize(text, code(text, "git-status"));

    assert.ok(types(tokens).includes("ansi-fg-32"));
    assert.ok(types(tokens).includes("ansi-control"));
});