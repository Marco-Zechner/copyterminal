const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const { applyChanges } = require("../ui/agent-source");
const { START_MARKER, END_MARKER, INVOCATION_PREFIX } = require("../agent/protocol");

const fence = "`".repeat(3);
const outer = "`".repeat(4);

function wrap(lines, eol = "\n") {
    return [START_MARKER, ...lines, END_MARKER].join(eol);
}

function parse(source) {
    const result = agent.parse(source);

    assert.equal(result.ok, true, result.error);

    return result;
}

function find(source, type) {
    const module = parse(source).modules.find(module => module.type === type);

    assert.ok(module, `Missing ${type} module`);

    return module;
}

function fails(source, pattern) {
    const result = agent.parse(source);

    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    assert.ok(result.line >= 1);
    assert.ok(result.column >= 1);

    return result;
}

test("the new invocation syntax executes a real read", async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-parser-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    fs.writeFileSync(path.join(cwd, "file.txt"), "Parser integration test");

    const parsed = parse(wrap(['~~:read path="file.txt"']));
    const output = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: parsed.cleanedInput, cwd,
            onOutput: text => output.push(text),
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.code, 0);
    assert.match(output.join(""), /Parser integration test/);
});

test("legacy and unknown invocations are rejected", () => {
    fails(wrap([":read path=file.txt"]), /Legacy invocation/);
    fails(wrap([':section title="Legacy"']), /Legacy invocation/);
    fails(wrap(["~~:not-a-tool"]), /Unknown Agent invocation/);
    fails(wrap(["~~:"]), /Expected a tool/);
    fails(wrap(["~~:read! path=file.txt"]), /Expected whitespace/);
});

test("markers and invocations outside the Agent block do not execute", () => {
    const source = [
        "~~:delete path=outside.txt",
        fence,
        START_MARKER,
        "~~:delete path=example.txt",
        END_MARKER,
        fence,
        wrap(["~~:echo safe"]),
        "~~:delete path=outside.txt"
    ].join("\n");

    const modules = parse(source).modules;

    assert.equal(modules.filter(module => module.type === "delete").length, 0);
    assert.equal(modules.filter(module => module.type === "echo").length, 1);
});

test("structural whitespace and all supported line endings are accepted", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = [
            "",
            "   " + START_MARKER + "   ",
            "",
            "\t~~:read path=file.txt   ",
            "",
            "   " + END_MARKER + "  ",
            ""
        ].join(eol);

        const result = parse(source);

        assert.equal(result.cleanedInput, source);
        assert.equal(result.modules.find(module => module.type === "read").args.path, "file.txt");
    }
});

test("inline-code arguments and individually escaped structural lines work", () => {
    const source = wrap([
        '  \\~~:read `path="my file.txt" start=2 lines=8` \\',
        '\\~~:section title="Inspection"'
    ]);

    assert.deepEqual(find(source, "read").args, {
        path: "my file.txt", start: "2", lines: "8"
    });

    assert.equal(find(source, "section").args.title, "Inspection");
});

test("quoted arguments preserve paths, escapes, hyphenated names and values", () => {
    const source = wrap([
        String.raw`~~:delete path="C:\my folder\file.txt" has-lines=10`,
        String.raw`~~:search query="a \"quoted\" value" path=some-folder regex=false`,
        "~~:search query='it\\'s literal' path=C:\\folder\\"
    ]);

    const modules = parse(source).modules;

    assert.deepEqual(modules.find(module => module.type === "delete").args, {
        path: String.raw`C:\my folder\file.txt`,
        "has-lines": "10"
    });

    const searches = modules.filter(module => module.type === "search");

    assert.equal(searches[0].args.query, 'a "quoted" value');
    assert.equal(searches[0].args.path, "some-folder");
    assert.equal(searches[0].args.regex, "false");
    assert.equal(searches[1].args.query, "it's literal");
    assert.equal(searches[1].args.path, "C:\\folder\\");
});

test("malformed and duplicate arguments receive explicit diagnostics", () => {
    const cases = [
        ["~~:read path", /Expected '='/],
        ["~~:read path=", /Missing value/],
        ['~~:read path="unfinished', /Unterminated quoted/],
        ['~~:read path="a"lines=2', /separated by whitespace/],
        ["~~:read path=a path=b", /Duplicate argument/],
        ["~~:read path=a unexpected", /Expected '='/],
        ["~~:read `path=a", /Missing closing inline-code/],
        ['~~:read path=a"b', /Unexpected quotation/],
        ["~~:pwsh extra=true", /not header arguments/]
    ];

    for (const [line, pattern] of cases) {
        const error = fails(wrap([line]), pattern);

        assert.equal(error.line, 2);
    }
});

test("argument keys cannot modify the result object prototype", () => {
    const module = find(wrap(["~~:read path=file.txt __proto__=value"]), "read");

    assert.equal(Object.getPrototypeOf(module.args), Object.prototype);
    assert.equal(Object.hasOwn(module.args, "__proto__"), true);
    assert.equal(module.args.__proto__, "value");
});

test("raw echo and git commands are not interpreted as arguments", () => {
    const raw = 'hello path="a b" value=x=y unmatched="';

    const source = wrap([
        "~~:echo " + raw,
        "~~:git log --format=%h -- file.txt"
    ]);

    assert.equal(find(source, "echo").value, raw);
    assert.deepEqual(find(source, "echo").args, {});
    assert.equal(find(source, "git").value, "log --format=%h -- file.txt");
});

test("longer fences preserve nested fences, marker lines and tool-like payloads", () => {
    const payload = [
        "# Example",
        fence + "javascript",
        "~~:delete path=must-not-execute.txt",
        START_MARKER,
        END_MARKER,
        fence,
        "",
        "C:\\folder\\"
    ].join("\n");

    const source = wrap([
        "~~:write path=example.md",
        outer,
        payload,
        outer + "`",
        "~~:echo complete"
    ]);

    const modules = parse(source).modules;

    assert.equal(modules.find(module => module.type === "write").value, payload);
    assert.equal(modules.filter(module => module.type === "delete").length, 0);
    assert.equal(modules.filter(module => module.type === "echo").length, 1);
});

test("standalone fenced examples cannot invoke tools", () => {
    const modules = parse(wrap([
        outer,
        "~~:delete path=example.txt",
        fence,
        "~~:read path=example.txt",
        fence,
        outer,
        "~~:echo real"
    ])).modules;

    assert.equal(modules.filter(module => module.type === "delete").length, 0);
    assert.equal(modules.filter(module => module.type === "read").length, 0);
    assert.equal(modules.filter(module => module.type === "echo").length, 1);
});

test("missing and malformed fences produce errors", () => {
    fails(wrap([
        "~~:write path=file.txt", "no fence"
    ]), /opening code fence/);

    fails(wrap([
        "~~:write path=file.txt", outer, "content", fence
    ]), /closing code fence/);

    fails(wrap([
        "~~:replace path=file.txt", fence, "old", fence
    ]), /opening code fence/);
});

test("escaped-line transport removes exactly one backslash per physical line", () => {
    const payload = ["plain", "C:\\folder\\", "", "\\\\", "last"].join("\r\n");

    const normal = wrap([
        "~~:write path=file.txt",
        fence,
        ...payload.split("\r\n"),
        fence
    ], "\r\n");

    const escaped = normal.split("\r\n").map(line => line + "\\").join("\r\n");

    const result = parse(escaped);
    const write = result.modules.find(module => module.type === "write");

    assert.equal(result.cleanedInput, escaped);
    assert.equal(write.value, payload);
    assert.equal(write.transportEscaped, true);
    assert.equal(escaped.slice(write.sourceStart, write.sourceEnd).split("\r\n").every(line => line.endsWith("\\")), true);
});

test("literal payload backslashes are preserved outside transport mode", () => {
    const payload = ["one\\", "\\\\", "three\\", ""].join("\n");

    const source = wrap([
        "~~:write path=file.txt",
        fence,
        payload,
        fence
    ]);

    const write = find(source, "write");

    assert.equal(write.value, payload);
    assert.equal(write.transportEscaped, false);
});

test("inconsistent escaped-line transport is rejected instead of guessed", () => {
    const source = [
        START_MARKER + "\\",
        "~~:write path=file.txt\\",
        fence + "\\",
        "not transport escaped",
        fence + "\\",
        END_MARKER + "\\"
    ].join("\n");

    fails(source, /Ambiguous escaped-line transport/);
});

test("duplicate and reversed boundary markers fail outside fences", () => {
    fails([START_MARKER, START_MARKER, END_MARKER].join("\r"), /Duplicate/);
    fails([START_MARKER, END_MARKER, END_MARKER].join("\n"), /Duplicate/);
    fails([END_MARKER, START_MARKER].join("\n"), /appears before/);
    fails(START_MARKER, /Missing/);
});

test("serialization supports both quote types and literal backslashes in edited arguments", () => {
    const source = wrap(['~~:read path="original.txt"']);
    const original = find(source, "read");
    const value = 'both "quotes" and \'apostrophes\' C:\\folder\\';

    const changed = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{ original, updated: { ...original, args: { path: value } } }]
    ).raw;

    assert.equal(find(changed, "read").args.path, value);
});

test("serialized payload edits automatically choose sufficiently long fences", () => {
    const source = wrap(["~~:write path=file.txt", fence, "original", fence]);
    const original = find(source, "write");

    const value = [
        outer,
        START_MARKER,
        "~~:delete path=example.txt",
        END_MARKER,
        outer,
        "literal content"
    ].join("\n");

    const changed = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{ original, updated: { ...original, value } }]
    ).raw;

    assert.equal(find(changed, "write").value, value);
    assert.ok(changed.includes("`".repeat(5)));
    assert.equal(parse(changed).modules.filter(module => module.type === "delete").length, 0);
});

test("edited transport-escaped modules retain the global transport format", () => {
    const plain = wrap([
        "~~:write path=file.txt",
        fence,
        "original",
        fence,
        "~~:read path=file.txt"
    ]);

    const source = plain.split("\n").map(line => line + "\\").join("\n");
    const original = find(source, "write");

    const value = ["updated\\", fence, "last"].join("\n");

    const changed = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{
            original,
            updated: {
                ...original,
                args: { ...original.args, path: "edited file.txt" },
                value
            }
        }]
    ).raw;

    assert.ok(changed.split("\n").every(line => line.endsWith("\\")));

    const write = find(changed, "write");

    assert.equal(write.value, value);
    assert.equal(write.args.path, "edited file.txt");
    assert.equal(find(changed, "read").args.path, "file.txt");
});

test("unchanged source retains its exact raw representation and source spans", () => {
    const source = [
        "Introduction",
        "  " + START_MARKER,
        "",
        '\\~~:read `path="a file.txt"`',
        "",
        END_MARKER,
        "Footer"
    ].join("\r");

    const result = parse(source);
    const read = result.modules.find(module => module.type === "read");

    assert.equal(source.slice(read.sourceStart, read.sourceEnd), '\\~~:read `path="a file.txt"`');

    assert.equal(applyChanges({
        prefix: "Introduction\r",
        raw: source.slice("Introduction\r".length, -"Footer".length),
        suffix: "Footer"
    }, []).prefix, "Introduction\r");

    assert.equal(result.cleanedInput, source);
    assert.equal(INVOCATION_PREFIX, "~~:");
});