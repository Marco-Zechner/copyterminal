const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const agent = require("../agent");
const read = require("../agent/tools/read");
const write = require("../agent/tools/write");
const remove = require("../agent/tools/delete");
const replace = require("../agent/tools/replace");
const overwrite = require("../agent/tools/overwrite-lines");

const {
    readTextSnapshot, splitTextLines, encodeText
} = require("../agent/tools/file-utils");

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-file-safety-"));
    const context = { cwd, validCodeBlock: true };

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    function put(relative, bytes) {
        const file = path.join(cwd, relative);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);

        return file;
    }

    return { cwd, context, put };
}

function ok(result) {
    assert.equal(result.ok, true, result.error);
    return result;
}

function fails(result, pattern) {
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    return result;
}

function hash(bytes) {
    return crypto.createHash("sha256").update(bytes).digest("hex");
}

function assertNoTemporaryFiles(directory) {
    assert.ok(!fs.readdirSync(directory).some(name => name.startsWith(".copyterminal-")));
}

test("partial reads report hashes of complete original bytes", t => {
    const f = fixture(t);

    const bytes = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("first\r\nsecond\r\nthird\r\n")
    ]);

    f.put("file.txt", bytes);

    const result = ok(read.run({ path: "file.txt", start: 1, lines: 1 }, f.context));

    assert.ok(result.output.includes(`SHA-256: ${hash(bytes)}`));
    assert.match(result.output, /Total lines: 3/);
    assert.match(result.output, /Encoding: utf8 \(BOM\)/);
    assert.match(result.output, /Line endings: CRLF/);
    assert.match(result.output, /Final newline: yes/);
    assert.match(result.output, /second/);
    assert.doesNotMatch(result.output, /first|third/);
});

test("read, write, delete and overwrite-lines use consistent physical line counts", t => {
    const f = fixture(t);

    const cases = [
        ["", 0],
        ["one", 1],
        ["one\n", 1],
        ["one\r\n", 1],
        ["one\r", 1],
        ["\n", 1],
        ["one\n\n", 2],
        ["one\r\ntwo\r\n", 2]
    ];

    for (const [text, count] of cases) {
        const file = f.put("file.txt", text);

        assert.equal(splitTextLines(text).length, count);
        assert.equal(readTextSnapshot(file).lines.length, count);

        const result = ok(read.run({ path: "file.txt" }, f.context));
        assert.ok(result.output.includes(`Total lines: ${count}\r\n`));

        ok(overwrite.run({
            path: "file.txt",
            start: count,
            endExclude: count,
            content: ""
        }, f.context));

        assert.equal(fs.readFileSync(file, "utf8"), text);

        fails(remove.run({
            path: "file.txt", "has-lines": count + 1
        }, f.context), /expected .* lines/);

        ok(remove.run({
            path: "file.txt", "has-lines": count
        }, f.context));

        const created = ok(write.run({
            path: "file.txt", content: text
        }, f.context));

        assert.ok(created.output.includes(`${count} lines -`));

        fs.unlinkSync(file);
    }
});

test("stale and malformed hashes prevent every file modification", t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original\n");
    const stale = hash(Buffer.from("old content"));

    const operations = [
        [write, { path: "file.txt", overwrite: true, content: "updated" }],
        [remove, { path: "file.txt" }],
        [replace, { path: "file.txt", oldContent: "original", newContent: "updated" }],
        [overwrite, { path: "file.txt", start: 0, endExclude: 1, content: "updated" }]
    ];

    for (const [tool, args] of operations) {
        fails(tool.run({ ...args, expectedHash: stale }, f.context), /Hash mismatch/);
        fails(tool.run({ ...args, expectedHash: "invalid" }, f.context), /64 hexadecimal/);
        assert.equal(fs.readFileSync(file, "utf8"), "original\n");
    }

    fails(write.run({
        path: "new.txt", overwrite: true, content: "new", expectedHash: stale
    }, f.context), /existing file/);

    assert.equal(fs.existsSync(path.join(f.cwd, "new.txt")), false);
    assertNoTemporaryFiles(f.cwd);
});

test("correct hashes permit guarded modifications and are updated afterward", t => {
    const f = fixture(t);
    const file = f.put("file.txt", "one\ntwo");

    let current = hash(fs.readFileSync(file));

    ok(replace.run({
        path: "file.txt",
        oldContent: "one",
        newContent: "first",
        expectedHash: current
    }, f.context));

    current = hash(fs.readFileSync(file));

    ok(overwrite.run({
        path: "file.txt",
        start: 1,
        endExclude: 2,
        startsWith: "two",
        content: "second",
        expectedHash: current.toUpperCase()
    }, f.context));

    current = hash(fs.readFileSync(file));

    const result = ok(write.run({
        path: "file.txt",
        overwrite: true,
        content: "final",
        expectedHash: current
    }, f.context));

    assert.equal(fs.readFileSync(file, "utf8"), "final");

    current = hash(fs.readFileSync(file));
    assert.ok(result.output.includes(`SHA-256: ${current}`));

    ok(remove.run({
        path: "file.txt", expectedHash: current
    }, f.context));

    assert.equal(fs.existsSync(file), false);
    assertNoTemporaryFiles(f.cwd);
});

test("text modifications preserve supported encodings, BOMs and uniform line endings", t => {
    const f = fixture(t);

    const formats = [
        { encoding: "utf8", bom: Buffer.alloc(0) },
        { encoding: "utf8", bom: Buffer.from([0xef, 0xbb, 0xbf]) },
        { encoding: "utf16le", bom: Buffer.from([0xff, 0xfe]) },
        { encoding: "utf16be", bom: Buffer.from([0xfe, 0xff]) }
    ];

    for (const format of formats) {
        for (const eol of ["\n", "\r\n", "\r"]) {
            const original = ["one", "two", "three"].join(eol) + eol;
            const file = f.put("file.txt", encodeText(original, format));

            ok(replace.run({
                path: "file.txt", oldContent: "one\ntwo", newContent: "first\nsecond"
            }, f.context));

            assert.deepEqual(fs.readFileSync(file), encodeText(
                ["first", "second", "three"].join(eol) + eol, format
            ));

            ok(overwrite.run({
                path: "file.txt", start: 2, endExclude: 3, content: "third"
            }, f.context));

            assert.deepEqual(fs.readFileSync(file), encodeText(
                ["first", "second", "third"].join(eol) + eol, format
            ));

            ok(write.run({
                path: "file.txt", overwrite: true, content: "new\ncontent"
            }, f.context));

            assert.deepEqual(fs.readFileSync(file), encodeText(
                ["new", "content"].join(eol) + eol, format
            ));
        }
    }

    assertNoTemporaryFiles(f.cwd);
});

test("invalid encodings and mixed line endings cannot be silently corrupted", t => {
    const f = fixture(t);

    const invalid = [
        Buffer.from([0xc3, 0x28]),
        Buffer.from([0, 65, 66]),
        Buffer.from([0xff, 0xfe, 0x41]),
        Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])
    ];

    for (const bytes of invalid) {
        const file = f.put("file.txt", bytes);

        fails(read.run({ path: "file.txt" }, f.context), /encoding|Binary/i);

        fails(write.run({
            path: "file.txt", overwrite: true, content: "replacement"
        }, f.context), /encoding|Binary/i);

        assert.deepEqual(fs.readFileSync(file), bytes);
    }

    const mixed = "one\r\ntwo\nthree";
    const file = f.put("file.txt", mixed);

    assert.match(ok(read.run({ path: "file.txt" }, f.context)).output, /Line endings: mixed/);

    fails(replace.run({
        path: "file.txt", oldContent: "one", newContent: "first"
    }, f.context), /Mixed line endings/);

    fails(overwrite.run({
        path: "file.txt", start: 0, endExclude: 1, content: "first"
    }, f.context), /Mixed line endings/);

    fails(write.run({
        path: "file.txt", overwrite: true, content: "replacement"
    }, f.context), /Mixed line endings/);

    assert.equal(fs.readFileSync(file, "utf8"), mixed);
});

test("exact range validation rejects stale content and out-of-bounds ranges", t => {
    const f = fixture(t);
    const file = f.put("file.txt", "one\r\n  two\r\nthree\r\n");

    const args = {
        path: "file.txt",
        start: 0,
        endExclude: 2,
        expectedRange: true,
        content: "first\n  second"
    };

    fails(overwrite.run({
        ...args, expectedContent: "one\ntwo"
    }, f.context), /range mismatch/);

    fails(overwrite.run({
        ...args, expectedContent: "one\n  two", endExclude: 9
    }, f.context), /exceeds file length/);

    fails(overwrite.run(args, f.context), /requires an expected/);

    assert.equal(fs.readFileSync(file, "utf8"), "one\r\n  two\r\nthree\r\n");

    ok(overwrite.run({
        ...args, expectedContent: "one\n  two"
    }, f.context));

    assert.equal(fs.readFileSync(file, "utf8"), "first\r\n  second\r\nthree\r\n");
});

test("expected range payloads are parsed and passed through Agent execution", async t => {
    const f = fixture(t);
    const file = f.put("file.txt", "one\ntwo\n");
    const fence = String.fromCharCode(96).repeat(3);

    const source = [
        "@agent-start",
        '~~:overwrite-lines path="file.txt" start=0 endExclude=1 expectedRange=true',
        fence,
        "one",
        fence,
        fence,
        "first",
        fence,
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true);
    assert.equal(parsed.cleanedInput, source);

    const module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(module.expectedContent, "one");
    assert.equal(module.value, "first");

    const exit = await new Promise(resolve => {
        assert.equal(agent.run({
            input: parsed.cleanedInput,
            cwd: f.cwd,
            onOutput: () => {},
            onExit: resolve
        }).ok, true);
    });

    assert.equal(exit.code, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "first\ntwo\n");

    const missing = source.replace([fence, "first", fence, ""].join("\n"), "");

    assert.equal(agent.parse(missing).ok, false);
});

test("failed temporary writes and failed renames leave original bytes unchanged", t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");

    const realWrite = fs.writeFileSync;
    const realRename = fs.renameSync;

    try {
        fs.writeFileSync = function (target, ...args) {
            if (typeof target === "number") {
                realWrite.call(this, target, Buffer.from("partial"));
                throw new Error("Simulated temporary write failure");
            }

            return realWrite.call(this, target, ...args);
        };

        fails(write.run({
            path: "file.txt", overwrite: true, content: "replacement"
        }, f.context), /Simulated temporary write failure/);
    } finally {
        fs.writeFileSync = realWrite;
    }

    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assertNoTemporaryFiles(f.cwd);

    try {
        fs.renameSync = () => { throw new Error("Simulated rename failure"); };

        fails(write.run({
            path: "file.txt", overwrite: true, content: "replacement"
        }, f.context), /Simulated rename failure/);
    } finally {
        fs.renameSync = realRename;
    }

    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assertNoTemporaryFiles(f.cwd);
});

test("concurrent changes are detected before publication", t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");

    const realSync = fs.fsyncSync;

    try {
        fs.fsyncSync = function (fd) {
            realSync.call(this, fd);
            fs.writeFileSync(file, "external edit");
        };

        fails(write.run({
            path: "file.txt", overwrite: true, content: "replacement"
        }, f.context), /File changed during modification/);
    } finally {
        fs.fsyncSync = realSync;
    }

    assert.equal(fs.readFileSync(file, "utf8"), "external edit");
    assertNoTemporaryFiles(f.cwd);

    const newFile = path.join(f.cwd, "new.txt");

    try {
        fs.fsyncSync = function (fd) {
            realSync.call(this, fd);
            fs.writeFileSync(newFile, "external creation");
        };

        fails(write.run({
            path: "new.txt", content: "our creation"
        }, f.context), /EEXIST|already exists/i);
    } finally {
        fs.fsyncSync = realSync;
    }

    assert.equal(fs.readFileSync(newFile, "utf8"), "external creation");
    assertNoTemporaryFiles(f.cwd);
});

test("file tools refuse paths through symbolic links and Windows junctions", t => {
    const f = fixture(t);

    const directory = path.join(f.cwd, "actual");
    const link = path.join(f.cwd, "linked");
    const file = f.put("actual/file.txt", "original");

    fs.symlinkSync(directory, link, process.platform === "win32" ? "junction" : "dir");

    const operations = [
        [read, { path: "linked/file.txt" }],
        [write, { path: "linked/file.txt", overwrite: true, content: "updated" }],
        [write, { path: "linked/new.txt", content: "new" }],
        [remove, { path: "linked/file.txt" }],
        [replace, { path: "linked/file.txt", oldContent: "original", newContent: "updated" }],
        [overwrite, { path: "linked/file.txt", start: 0, endExclude: 1, content: "updated" }]
    ];

    for (const [tool, args] of operations) {
        fails(tool.run(args, f.context), /Symbolic link or junction/);
    }

    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assert.equal(fs.existsSync(path.join(directory, "new.txt")), false);
});

test("binary deletion remains available with a byte hash but not a text line guard", t => {
    const f = fixture(t);
    const bytes = Buffer.from([0, 1, 2, 3, 255]);
    const file = f.put("binary.dat", bytes);

    fails(remove.run({
        path: "binary.dat", "has-lines": 1
    }, f.context), /encoding|Binary/i);

    assert.deepEqual(fs.readFileSync(file), bytes);

    ok(remove.run({
        path: "binary.dat", expectedHash: hash(bytes)
    }, f.context));

    assert.equal(fs.existsSync(file), false);
});