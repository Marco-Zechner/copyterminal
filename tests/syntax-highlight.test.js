const test = require("node:test");
const assert = require("node:assert/strict");

const Prism = require("prismjs");
const loadLanguages = require("prismjs/components/");

const {
    LIMITS, withinLimits, tokenize, renderTokens, render
} = require("../ui/syntax-highlight");

loadLanguages([
    "powershell", "diff", "javascript", "typescript", "json",
    "markup", "css", "python", "java", "csharp", "bash", "sql"
]);

function createDocument() {
    class Node {
        constructor(tag, text = "") {
            this.tagName = tag;
            this.text = text;
            this.children = [];
            this.className = "";
        }

        append(...children) {
            this.children.push(...children);
        }

        get textContent() {
            return this.text + this.children.map(child => child.textContent).join("");
        }

        set innerHTML(value) {
            throw new Error("Unsafe HTML insertion attempted.");
        }
    }

    return {
        createDocumentFragment: () => new Node("FRAGMENT"),
        createElement: tag => new Node(tag.toUpperCase()),
        createTextNode: text => new Node("#TEXT", text)
    };
}

function collectClasses(node) {
    return [
        ...node.className.split(" ").filter(Boolean),
        ...node.children.flatMap(collectClasses)
    ];
}

test("highlight size limits accept their exact boundaries", () => {
    assert.equal(withinLimits("a".repeat(LIMITS.maxLineLength)), true);
    assert.equal(withinLimits("\n".repeat(LIMITS.maxLines - 1)), true);

    const full = ("a".repeat(9999) + "\n").repeat(20);

    assert.equal(full.length, LIMITS.maxChars);
    assert.equal(withinLimits(full), true);
});

test("oversized documents and pathological line lengths use plain text", () => {
    assert.equal(withinLimits("a".repeat(LIMITS.maxLineLength + 1)), false);
    assert.equal(withinLimits("\n".repeat(LIMITS.maxLines)), false);
    assert.equal(withinLimits("a".repeat(LIMITS.maxChars + 1)), false);
    assert.equal(withinLimits(null), false);

    const document = createDocument();

    assert.equal(render("a".repeat(LIMITS.maxLineLength + 1),
        "javascript", Prism, document), null);
});

test("CRLF is counted as one logical newline in highlighting limits", () => {
    assert.equal(withinLimits("\r\n".repeat(LIMITS.maxLines - 1)), true);
    assert.equal(withinLimits("\r".repeat(LIMITS.maxLines - 1)), true);
    assert.equal(withinLimits("\r\n".repeat(LIMITS.maxLines)), false);
});

test("unsupported languages safely fall back to plain text", () => {
    const document = createDocument();

    for (const language of [null, "", "unknown", "__proto__", "constructor"]) {
        assert.equal(render("source text", language, Prism, document), null);
    }

    assert.equal(render("source", "javascript", undefined, document), null);
});

test("PowerShell source produces useful syntax tokens without changing text", () => {
    const source = '$files = Get-ChildItem -Recurse\n# comment\nWrite-Output "Hello"';

    const fragment = render(source, "powershell", Prism, createDocument());

    assert.ok(fragment);
    assert.equal(fragment.textContent, source);

    const classes = collectClasses(fragment);

    assert.ok(classes.includes("syntax-variable"));
    assert.ok(classes.includes("syntax-string"));
    assert.ok(classes.includes("syntax-comment"));
});

test("diff records produce distinct insertion and deletion tokens", () => {
    const source = "@@ -1 +1 @@\n-old\n+new";

    const fragment = render(source, "diff", Prism, createDocument());

    assert.ok(fragment);
    assert.equal(fragment.textContent, source);

    const classes = collectClasses(fragment);

    assert.ok(classes.includes("syntax-coord"));
    assert.ok(classes.includes("syntax-deleted-sign") || classes.includes("syntax-deleted"));
    assert.ok(classes.includes("syntax-inserted-sign") || classes.includes("syntax-inserted"));
});

test("all supported source languages preserve the complete input", () => {
    const examples = {
        javascript: 'const text = "Grüße 😀";\r\n// comment',
        typescript: 'const value: number = 42;',
        json: '{"enabled": true}',
        markup: '<div title="test">Hello</div>',
        css: '.element { color: red; }',
        python: 'def greet():\n    return "Hello"',
        java: 'class Example { int count = 42; }',
        csharp: 'var message = "Hello";',
        bash: 'echo "$HOME"',
        sql: 'SELECT * FROM users WHERE id = 1;',
        powershell: 'Get-ChildItem -Force',
        diff: '@@ -1 +1 @@\n-old\n+new\n'
    };

    for (const [language, source] of Object.entries(examples)) {
        const fragment = render(source, language, Prism, createDocument());

        assert.ok(fragment, language);
        assert.equal(fragment.textContent, source, language);
    }
});

test("HTML-looking input remains inert text rather than executable DOM", () => {
    const source = '<img src=x onerror=alert(1)><script>alert(2)</script>';

    const fragment = render(source, "markup", Prism, createDocument());

    assert.ok(fragment);
    assert.equal(fragment.textContent, source);

    function verify(node) {
        assert.ok(["FRAGMENT", "SPAN", "#TEXT"].includes(node.tagName));

        for (const child of node.children) verify(child);
    }

    verify(fragment);
});

test("nested tokens and aliases use sanitized CSS class names", () => {
    const fragment = renderTokens([
        {
            type: "string",
            alias: ["valid-alias", 'bad"attribute', "another alias"],
            content: [
                '"',
                { type: "variable", content: "$name" },
                '"'
            ]
        }
    ], createDocument(), '"$name"');

    assert.equal(fragment.textContent, '"$name"');
    assert.ok(collectClasses(fragment).includes("syntax-valid-alias"));
    assert.ok(collectClasses(fragment).includes("syntax-variable"));
    assert.ok(!collectClasses(fragment).some(name => name.includes('"')));
});

test("incorrect token content is rejected instead of displaying altered source", () => {
    assert.throws(() => renderTokens([
        { type: "string", content: "different" }
    ], createDocument(), "original"), /does not match/);

    const brokenPrism = {
        languages: { example: {} },
        tokenize: () => ["different"]
    };

    assert.equal(render("original", "example", brokenPrism, createDocument()), null);
});

test("tokenization errors fall back safely", () => {
    const brokenPrism = {
        languages: { example: {} },
        tokenize() {
            throw new Error("Expected tokenizer failure");
        }
    };

    assert.equal(render("example", "example", brokenPrism, createDocument()), null);
});

test("excessive nesting and token counts are rejected", () => {
    let nested = "source";

    for (let i = 0; i <= LIMITS.maxDepth; i++) {
        nested = { type: "nested", content: nested };
    }

    assert.throws(() => renderTokens(nested, createDocument(), "source"),
        /nesting limit/);

    const excessive = Array.from({ length: LIMITS.maxNodes + 1 }, () => "x");

    assert.throws(() => renderTokens(excessive, createDocument(), excessive.join("")),
        /node limit/);
});

test("tokenization is skipped before Prism is invoked for oversized documents", () => {
    let calls = 0;

    const prism = {
        languages: { example: {} },
        tokenize() {
            calls++;
            return [];
        }
    };

    assert.equal(tokenize("x".repeat(LIMITS.maxLineLength + 1), "example", prism), null);
    assert.equal(calls, 0);
});