const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const agent = require("../agent");
const replace = require("../agent/tools/replace");
const { sha256 } = require("../agent/tools/file-utils");
const { validateToolResult } = require("../agent/tools/tool-result");

function fixture(t, content = "old\nold\nold\n") {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-replace-"));
    const file = path.join(cwd, "file.txt");

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    fs.writeFileSync(file, content);

    return {
        cwd, file,
        get: () => fs.readFileSync(file, "utf8"),
        reset: () => fs.writeFileSync(file, content),
        run: args => validateToolResult(replace.run({
            path: "file.txt", oldContent: "old", newContent: "new", ...args
        }, { cwd }))
    };
}

function ok(result) {
    assert.equal(result.ok, true, result.error);
    return result.output;
}

function fails(result, pattern) {
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    return result.output;
}

test("replace defaults to one occurrence and count=0 replaces all", t => {
    const f = fixture(t);

    assert.match(ok(f.run({})), /1 replacements/);
    assert.equal(f.get(), "new\nold\nold\n");

    f.reset();

    assert.match(ok(f.run({ count: 2 })), /2 replacements/);
    assert.equal(f.get(), "new\nnew\nold\n");

    f.reset();

    assert.match(ok(f.run({ count: "0" })), /3 replacements/);
    assert.equal(f.get(), "new\nnew\nnew\n");

    f.reset();

    assert.match(ok(f.run({ count: 99 })), /3 replacements/);
    assert.equal(f.get(), "new\nnew\nnew\n");
});

test("expected validates the selected replacement count before writing", t => {
    const f = fixture(t);

    fails(f.run({ count: 0, expected: 1 }), /count mismatch/);
    fails(f.run({ count: 0, expected: 4 }), /count mismatch/);
    fails(f.run({ expected: 2 }), /cannot exceed/);

    assert.equal(f.get(), "old\nold\nold\n");

    ok(f.run({ count: 2, expected: 2 }));

    assert.equal(f.get(), "new\nnew\nold\n");
});

test("zero matches fail unless zero was explicitly expected", t => {
    const f = fixture(t);

    const output = fails(f.run({ oldContent: "missing" }), /0 replacements/);
    assert.match(output, /not found/);

    fails(f.run({ oldContent: "missing", expected: 1 }), /0 replacements/);

    assert.match(ok(f.run({ oldContent: "missing", expected: 0 })), /expected zero; file unchanged/);

    fails(f.run({ count: 0, expected: 0 }), /count mismatch/);

    assert.equal(f.get(), "old\nold\nold\n");
});

test("invalid counts, boolean values and unsupported options are rejected", t => {
    const f = fixture(t);

    for (const value of [-1, 1.5, Infinity, NaN, "", " ", "1e3", "0x10", "Infinity", true, null, Number.MAX_SAFE_INTEGER + 1]) {
        fails(f.run({ count: value }), /count must/);
        fails(f.run({ expected: value }), /expected must/);
    }

    fails(f.run({ dryRun: "yes" }), /dryRun must/);
    fails(f.run({ whitespaceInsensitive: 1 }), /whitespaceInsensitive must/);
    fails(f.run({ regex: true }), /Unknown replace argument/);
    fails(f.run({ oldContent: "" }), /cannot be empty/);

    assert.equal(f.get(), "old\nold\nold\n");
});

test("literal matches are nonoverlapping and report original one-based line numbers", t => {
    const f = fixture(t, "old old\nsecond\nold\n");

    const output = ok(f.run({ count: 0, newContent: "$&" }));

    assert.match(output, /Match lines \(1-based\): 1, 1, 3/);
    assert.equal(f.get(), "$& $&\nsecond\n$&\n");

    fs.writeFileSync(f.file, "aaaa");

    ok(f.run({ count: 0, oldContent: "aa", newContent: "a" }));

    assert.equal(f.get(), "aa");
});

test("replace matches CRLF and LF payloads while preserving original file bytes", t => {
    const f = fixture(t);

    for (const eol of ["\n", "\r\n", "\r"]) {
        for (const finalNewline of [true, false]) {
            for (const payloadEol of ["\n", "\r\n"]) {
                const original = ["first", "old", "last"].join(eol) + (finalNewline ? eol : "");

                fs.writeFileSync(f.file, original);

                const output = ok(f.run({
                    oldContent: ["first", "old"].join(payloadEol),
                    newContent: ["new first", "new second"].join(payloadEol),
                    expected: 1
                }));

                assert.match(output, /Match lines \(1-based\): 1/);

                assert.equal(f.get(),
                    ["new first", "new second", "last"].join(eol) + (finalNewline ? eol : "")
                );
            }
        }
    }
});

test("exact matching reports whitespace differences without applying fuzzy changes", t => {
    const f = fixture(t, "    function example() {\n\treturn 1;\n}\n");

    const output = fails(f.run({
        oldContent: "function example() {\nreturn 1;\n}",
        newContent: "replacement"
    }), /0 replacements/);

    assert.match(output, /Possible whitespace-insensitive whole-line match/);
    assert.match(output, /No fuzzy replacement was applied/);
    assert.equal(f.get(), "    function example() {\n\treturn 1;\n}\n");
});

test("dry runs validate hashes and counts without modifying file bytes", t => {
    const f = fixture(t);
    const original = fs.readFileSync(f.file);
    const hash = sha256(original);

    const output = ok(f.run({
        count: 0, expected: 3, dryRun: true, expectedHash: hash
    }));

    assert.match(output, /Dry run: 3 proposed replacements/);
    assert.match(output, /Before: "old"/);
    assert.match(output, /After:  "new"/);
    assert.ok(output.includes(`Current SHA-256: ${hash}`));
    assert.ok(output.includes(`Proposed SHA-256: ${sha256(Buffer.from("new\nnew\nnew\n"))}`));
    assert.deepEqual(fs.readFileSync(f.file), original);

    fails(f.run({ dryRun: true, expectedHash: "a".repeat(64) }), /Hash mismatch/);
    fails(f.run({ dryRun: true, count: 0, expected: 2 }), /count mismatch/);

    assert.deepEqual(fs.readFileSync(f.file), original);
    assert.deepEqual(fs.readdirSync(f.cwd), ["file.txt"]);
});

test("whitespace-insensitive matching supports guarded unique whole-line replacements", t => {
    const f = fixture(t, "before\r\n\tconst  value = 1;  \r\nafter\r\n");

    const args = {
        oldContent: "const value = 1;",
        newContent: "    const value = 2;",
        whitespaceInsensitive: true
    };

    fails(f.run(args), /require expectedHash and expected=1/);

    const preview = ok(f.run({ ...args, dryRun: true, expected: 1 }));

    const hash = sha256(fs.readFileSync(f.file));

    assert.match(preview, /Match lines \(1-based\): 2/);
    assert.ok(preview.includes(JSON.stringify("\tconst  value = 1;  ")));
    assert.ok(preview.includes(`Current SHA-256: ${hash}`));
    assert.equal(f.get(), "before\r\n\tconst  value = 1;  \r\nafter\r\n");

    ok(f.run({ ...args, expected: 1, expectedHash: hash }));

    assert.equal(f.get(), "before\r\n    const value = 2;\r\nafter\r\n");
});

test("whitespace-insensitive matching rejects ambiguity including overlapping matches", t => {
    const f = fixture(t, "  old\n\told\nold\n");

    fails(f.run({
        whitespaceInsensitive: true, dryRun: true
    }), /Ambiguous/);

    fails(f.run({
        whitespaceInsensitive: true,
        expected: 1,
        expectedHash: sha256(fs.readFileSync(f.file))
    }), /Ambiguous/);

    fails(f.run({
        oldContent: "old\nold",
        whitespaceInsensitive: true,
        dryRun: true
    }), /Ambiguous/);

    assert.equal(f.get(), "  old\n\told\nold\n");
});

test("whitespace-insensitive matches preserve line boundaries and case sensitivity", t => {
    const f = fixture(t, "prefix old suffix\n  OLD\none\n\ttwo\n");

    fails(f.run({
        whitespaceInsensitive: true, dryRun: true
    }), /0 replacements/);

    fails(f.run({
        oldContent: "one two", whitespaceInsensitive: true, dryRun: true
    }), /0 replacements/);

    fails(f.run({
        oldContent: "  ", whitespaceInsensitive: true, dryRun: true
    }), /non-whitespace/);

    fails(f.run({
        oldContent: "one\n", whitespaceInsensitive: true, dryRun: true
    }), /line terminator/);

    const output = ok(f.run({
        oldContent: "one\n  two",
        whitespaceInsensitive: true, dryRun: true
    }));

    assert.match(output, /Match lines \(1-based\): 3/);
    assert.equal(f.get(), "prefix old suffix\n  OLD\none\n\ttwo\n");
});

test("identical replacements succeed without rewriting the target", t => {
    const f = fixture(t);
    const realRename = fs.renameSync;

    try {
        fs.renameSync = () => { throw new Error("Unnecessary rewrite"); };

        assert.match(ok(f.run({
            newContent: "old", count: 0
        })), /identical bytes/);
    } finally {
        fs.renameSync = realRename;
    }

    assert.equal(f.get(), "old\nold\nold\n");
});

test("new replace arguments pass through the actual Agent parser and processor", async t => {
    const f = fixture(t);
    const fence = String.fromCharCode(96).repeat(3);

    const source = [
        "@agent-start",
        '~~:replace path="file.txt" count=0 expected=3 dryRun=true',
        fence, "old", fence,
        fence, "new", fence,
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const output = [];

    const exit = await new Promise(resolve => {
        assert.equal(agent.run({
            input: parsed.cleanedInput,
            cwd: f.cwd,
            onOutput: text => output.push(text),
            onExit: resolve
        }).ok, true);
    });

    assert.equal(exit.code, 0);
    assert.match(output.join(""), /Dry run: 3 proposed replacements/);
    assert.equal(f.get(), "old\nold\nold\n");
});