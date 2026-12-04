const test = require("node:test");
const assert = require("node:assert/strict");

const Prism = require("prismjs");
const loadLanguages = require("prismjs/components/");

const {
    languageForLabel, languageForPath, languageForTool,
    tokenizeGit, tokenizeArguments, tokenizeAgent
} = require("../ui/agent-highlight");

const { tokenize } = require("../ui/syntax-highlight");

loadLanguages([
    "powershell", "diff", "javascript", "typescript", "json",
    "markup", "css", "python", "java", "csharp", "bash", "sql"
]);

const fence = "`".repeat(3);
const longFence = fence + "`";
const wrap = (...lines) => ["@agent-start", ...lines, "@agent-end"].join("\n");

function flatten(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(flatten).join("");
    return flatten(value.content);
}

function collect(value, type) {
    if (typeof value === "string") return [];
    if (Array.isArray(value)) return value.flatMap(item => collect(item, type));

    return [
        ...(value.type === type ? [flatten(value.content)] : []),
        ...collect(value.content, type)
    ];
}

function highlight(source) {
    const tokens = tokenizeAgent(source, Prism);

    assert.equal(flatten(tokens), source);

    return tokens;
}

test("language labels and file extensions map to installed grammars", () => {
    for (const [label, language] of Object.entries({
        JS: "javascript",
        ps1: "powershell",
        cs: "csharp",
        "c#": "csharp",
        xml: "markup",
        html: "markup",
        py: "python",
        ts: "typescript",
        diff: "diff"
    })) {
        assert.equal(languageForLabel(label), language);
        assert.ok(Prism.languages[language]);
    }

    assert.equal(languageForPath("src/Example.CS"), "csharp");
    assert.equal(languageForPath("C:\\folder with spaces\\script.ps1"), "powershell");
    assert.equal(languageForPath("folder.js/README"), null);
    assert.equal(languageForPath("unknown.xyz"), null);
    assert.equal(languageForLabel("__proto__"), null);
    assert.equal(languageForLabel("text"), null);
});

test("tool-specific language semantics override misleading fence labels", () => {
    assert.equal(languageForTool("patch", {}, "javascript"), "diff");
    assert.equal(languageForTool("pwsh", {}, "text"), "powershell");
    assert.equal(languageForTool("exec"), process.platform === "linux" ? "bash" : "powershell");
    assert.equal(languageForTool("bash", {}, "powershell"), "bash");
    assert.equal(languageForTool("git"), "git");

    assert.equal(languageForTool("write", { path: "file.js" }), "javascript");
    assert.equal(languageForTool("replace", { path: "file.js" }, "python"), "python");
    assert.equal(languageForTool("write", { path: "file.js" }, "text"), null);
    assert.equal(languageForTool("write", { path: "file.js" }, "unknown"), null);
});

test("Inline exec uses the native grammar and preserves every source character", () => {
    const linux = process.platform === "linux";
    const command = linux
        ? 'if true; then printf "%s" "$HOME"; fi'
        : '$value = "hello"; Write-Output $value';
    const source = wrap("~~:exec " + command);
    const expected = Prism.languages[linux ? "bash" : "powershell"];
    const selected = [];

    const prism = {
        languages: Prism.languages,
        tokenize(text, grammar) {
            selected.push(grammar);
            return Prism.tokenize(text, grammar);
        }
    };

    const tokens = tokenizeAgent(source, prism);

    assert.equal(flatten(tokens), source);
    assert.ok(selected.length > 0);
    assert.ok(selected.every(grammar => grammar === expected));
    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:exec"]);
});

test("Agent argument highlighting handles quotes escapes numbers and booleans", () => {
    const text = ' path="C:\\\\folder with spaces\\\\file.js" count=2 dryRun=true';
    const parsed = tokenizeArguments(text);

    assert.equal(flatten(parsed.tokens), text);
    assert.equal(parsed.args.path, "C:\\folder with spaces\\file.js");
    assert.equal(parsed.args.count, "2");
    assert.equal(parsed.args.dryRun, "true");

    assert.deepEqual(collect(parsed.tokens, "agent-argument"), [
        "path", "count", "dryRun"
    ]);

    assert.deepEqual(collect(parsed.tokens, "number"), ["2"]);
    assert.deepEqual(collect(parsed.tokens, "boolean"), ["true"]);
});

test("incomplete arguments and inline backticks remain highlightable", () => {
    for (const source of [
        ' path="unfinished value',
        " count=",
        " `path=file.js count=1`",
        " invalid __proto__=value",
        " path=first path=second"
    ]) {
        const parsed = tokenizeArguments(source);

        assert.equal(flatten(parsed.tokens), source);
    }
});

test("Git commands distinguish command names flags and quoted arguments", () => {
    const text = 'commit -m "A message with spaces" --no-verify';
    const tokens = tokenizeGit(text);

    assert.equal(flatten(tokens), text);
    assert.deepEqual(collect(tokens, "function"), ["commit"]);
    assert.deepEqual(collect(tokens, "parameter"), ["-m", "--no-verify"]);
    assert.deepEqual(collect(tokens, "string"), ['"A message with spaces"']);
});

test("mixed Agent JSON PowerShell diff and Git syntax is recognized", () => {
    const source = wrap(
        '~~:section title="Example"',
        '~~:write path="settings.json"',
        fence,
        '{"enabled": true}',
        fence,
        "~~:pwsh",
        fence,
        '$value = "hello"',
        fence,
        '~~:patch path="settings.json"',
        fence,
        "@@ -1 +1 @@",
        "-old",
        "+new",
        fence,
        "~~:git status --short"
    );

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-boundary"), [
        "@agent-start", "@agent-end"
    ]);

    assert.deepEqual(collect(tokens, "agent-directive"), ["~~:section"]);

    assert.deepEqual(collect(tokens, "agent-tool"), [
        "~~:write", "~~:pwsh", "~~:patch", "~~:git"
    ]);

    assert.ok(collect(tokens, "boolean").includes("true"));
    assert.ok(collect(tokens, "variable").includes("$value"));
    assert.ok(collect(tokens, "coord").length > 0);
    assert.ok(collect(tokens, "parameter").includes("--short"));
});

test("replace and guarded overwrite-lines highlight both payloads", () => {
    const source = wrap(
        '~~:replace path="src/main.js"',
        fence,
        'const oldValue = "old";',
        fence,
        "",
        fence,
        'const newValue = "new";',
        fence,
        '~~:overwrite-lines path="src/main.js" start=0 endExclude=1 expectedRange=true',
        fence,
        "const before = 1;",
        fence,
        fence,
        "const after = 2;",
        fence
    );

    const tokens = highlight(source);

    assert.equal(collect(tokens, "keyword").filter(value => value === "const").length, 4);
    assert.equal(collect(tokens, "agent-fence").length, 8);
});

test("longer fences prevent literal markers and invocations becoming Agent tokens", () => {
    const source = wrap(
        '~~:write path="example.txt"',
        longFence + "text",
        "@agent-end",
        "~~:echo literal",
        fence,
        "@agent-start",
        longFence,
        "~~:echo executable"
    );

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:write", "~~:echo"]);
    assert.equal(collect(tokens, "agent-boundary").length, 2);
    assert.equal(collect(tokens, "agent-fence").length, 2);
});

test("descriptive text and fenced examples outside the batch remain non-executable", () => {
    const source = [
        "~~:echo outside",
        fence + "text",
        "@agent-start",
        "~~:echo example",
        "@agent-end",
        fence,
        wrap("~~:echo actual"),
        "~~:echo outside again"
    ].join("\n");

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:echo"]);
    assert.equal(collect(tokens, "agent-boundary").length, 2);
});

test("incomplete input and unclosed payloads remain highlightable", () => {
    const source = [
        "@agent-start",
        '~~:write path="main.js"',
        fence + "javascript",
        "/* unfinished comment",
        "~~:echo literal"
    ].join("\n");

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:write"]);
    assert.equal(collect(tokens, "agent-boundary").length, 1);
    assert.ok(collect(tokens, "comment").length > 0);
});

test("escaped transport preserves source while highlighting decoded multiline payloads", () => {
    const source = [
        "@agent-start",
        '~~:write path="main.js"',
        fence,
        "/* first",
        "second */",
        'const value = "hello";',
        fence,
        "@agent-end"
    ].map(line => line + "\\").join("\r\n");

    const tokens = highlight(source);

    assert.equal(collect(tokens, "agent-transport").length, 8);
    assert.ok(collect(tokens, "keyword").includes("const"));
    assert.ok(collect(tokens, "comment").some(value => value.includes("second")));
});

test("structural escapes and all newline representations preserve source", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = [
            "  \\@agent-start",
            '  \\~~:write path="config.json"',
            "  \\" + fence,
            '{"value": 42}',
            "  \\" + fence,
            "  \\@agent-end",
            ""
        ].join(eol);

        const tokens = highlight(source);

        assert.deepEqual(collect(tokens, "agent-tool"), ["~~:write"]);
        assert.equal(collect(tokens, "agent-boundary").length, 2);
        assert.ok(collect(tokens, "number").includes("42"));
    }
});

test("shared renderer delegates Agent and Git tokenization", () => {
    const source = wrap("~~:echo literal");

    assert.equal(flatten(tokenize(source, "agent", Prism)), source);
    assert.equal(flatten(tokenize("status --short", "git", Prism)), "status --short");
});

test("unsupported embedded languages fall back to unchanged plain text", () => {
    const source = wrap(
        '~~:write path="example.unsupported"',
        fence + "unsupported",
        "<literal>&text",
        fence
    );

    const tokens = highlight(source);

    assert.deepEqual(collect(tokens, "agent-tool"), ["~~:write"]);
    assert.equal(collect(tokens, "tag").length, 0);
});