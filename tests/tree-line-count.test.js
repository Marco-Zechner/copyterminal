const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tree = require("../agent/tools/tree");
const read = require("../agent/tools/read");
const {
    createTreeLineCounter, MAX_TREE_LINE_FILE_BYTES,
    MAX_TREE_LINE_TOTAL_BYTES, MAX_TREE_LINE_FILES
} = require("../agent/tools/tree/line-count");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tree-lines-"));
    const root = path.join(fs.realpathSync.native(temporary), "project");
    const globalIgnoreFile = path.join(temporary, "default.gitignore");

    fs.mkdirSync(root);
    fs.writeFileSync(globalIgnoreFile, "");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function write(name, contents) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, contents);
        return file;
    }

    const context = { cwd: root, globalIgnoreFile };

    function list(args = {}) {
        const result = tree.run({ path: ".", ...args }, context);
        assert.equal(result.ok, true, result.error);
        return result.output;
    }

    return { temporary, root, context, write, list };
}

function fileLine(output, name) {
    const prefix = `FILE ${JSON.stringify(name)} (`;
    const lines = output.split(/\r\n|\r|\n/);
    const line = lines.find(value => value.trimStart().startsWith(prefix));

    assert.ok(line, `Missing Tree entry: ${name}`);
    return line.trimStart();
}

function assertCount(output, name, count) {
    const suffix = count === null ? ", lines unavailable)"
        : `, ${count} ${count === 1 ? "line" : "lines"})`;

    const line = fileLine(output, name);
    assert.ok(line.endsWith(suffix), line);
}

function utf16(text, bigEndian = false) {
    const bytes = Buffer.from(text, "utf16le");
    return Buffer.concat([
        Buffer.from(bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]),
        bigEndian ? bytes.swap16() : bytes
    ]);
}

test("Tree counts supported text files consistently with read", t => {
    const f = fixture(t);

    const files = [
        ["empty.txt", Buffer.alloc(0), 0],
        ["single.txt", "a", 1],
        ["one-terminated.txt", "a\n", 1],
        ["lf.txt", "a\nb\n", 2],
        ["crlf.txt", "a\r\nb\r\n", 2],
        ["cr.txt", "a\rb\r", 2],
        ["mixed.txt", "a\r\nb\rc\n", 3],
        ["blank.txt", "\n\n", 2],
        ["unicode.txt", "世界\r\nGrüße\n😀", 3],
        ["utf8-bom.txt", "\uFEFF世界\r\nsecond", 2],
        ["utf8-empty-bom.txt", "\uFEFF", 0],
        ["utf16le.txt", utf16("世界\r\n😀\rthird"), 3],
        ["utf16be.txt", utf16("one\rtwo\n😀\r\n", true), 3],
        ["utf16le-empty.txt", utf16(""), 0],
        ["utf16be-empty.txt", utf16("", true), 0],
        ["separator.txt", "a\n\u2028", 2]
    ];

    for (const [name, content] of files) f.write(name, content);

    const output = f.list({ all: true });

    for (const [name, , expected] of files) {
        assertCount(output, name, expected);

        const selected = f.list({ path: name });
        assertCount(selected, name, expected);

        const result = read.run({ path: name, lines: 0 }, f.context);
        assert.equal(result.ok, true, result.error);
        assert.match(result.output, new RegExp(`Total lines: ${expected}\\r?\\n`));
    }

    assert.equal(fileLine(output, "empty.txt"), 'FILE "empty.txt" (0 B, 0 lines)');
    assert.equal(fileLine(output, "single.txt"), 'FILE "single.txt" (1 B, 1 line)');
});

test("Binary-like and invalid encodings retain file metadata without false counts", t => {
    const f = fixture(t);

    const files = [
        ["nul.bin", Buffer.from([65, 0, 66])],
        ["invalid-utf8.bin", Buffer.from([0xc3, 0x28])],
        ["invalid-utf16le.bin", Buffer.from([0xff, 0xfe, 0x41])],
        ["invalid-utf16be.bin", Buffer.from([0xfe, 0xff, 0xd8, 0x00])],
        ["utf32.bin", Buffer.from([0xff, 0xfe, 0, 0, 65, 0, 0, 0])],
        ["unmarked-utf16.bin", Buffer.from("abc", "utf16le")],
        ["control.bin", Buffer.from([27, 91, 48, 109])],
        ["png.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])]
    ];

    for (const [name, contents] of files) f.write(name, contents);

    f.write("valid.txt", "valid");

    const output = f.list({ all: true });

    for (const [name, contents] of files) {
        assert.equal(fileLine(output, name),
            `FILE ${JSON.stringify(name)} (${contents.length} B, lines unavailable)`);
        assertCount(f.list({ path: name }), name, null);
    }

    assertCount(output, "valid.txt", 1);
});

test("Tree opens only files selected by traversal, regex and entry limits", t => {
    const f = fixture(t);

    f.write(".gitignore", "ignored/\n");
    f.write("ignored/hidden.txt", "hidden");
    f.write("src/deep/hidden.txt", "hidden");
    f.write("src/a.txt", "a");
    f.write("src/b.txt", "b");
    f.write("z.txt", "z");

    const opened = [];
    const originalOpen = fs.openSync;

    t.mock.method(fs, "openSync", function(file, ...args) {
        if (typeof file === "string" && file.endsWith(".txt")) {
            opened.push(path.relative(f.root, file).split(path.sep).join("/"));
        }
        return originalOpen.call(fs, file, ...args);
    });

    let output = f.list({ regex: "a\\.txt$", depth: 2 });

    assertCount(output, "a.txt", 1);
    assert.deepEqual(opened.splice(0), ["src/a.txt"]);

    output = f.list({ regex: "a\\.txt$", maxEntries: 1, depth: 2 });

    assert.match(output, /DIR "src"/);
    assert.doesNotMatch(output, /FILE "a.txt"/);
    assert.deepEqual(opened.splice(0), []);

    output = f.list({ all: true, depth: 0 });

    assert.match(output, /\[DEPTH LIMIT\]/);
    assert.deepEqual(opened.splice(0), []);

    output = f.list({ path: "z.txt", regex: "other" });

    assert.match(output, /\[NO MATCHES\]/);
    assert.deepEqual(opened.splice(0), []);

    output = f.list({ all: true, regex: "^ignored$", depth: 2 });

    assertCount(output, "hidden.txt", 1);
    assert.deepEqual(opened.splice(0), ["ignored/hidden.txt"]);
});

test("Oversized files are not opened and the exact per-file limit is supported", t => {
    const f = fixture(t);
    const limit = MAX_TREE_LINE_FILE_BYTES;

    const oversized = f.write("oversized.txt", "");
    fs.truncateSync(oversized, limit + 1);

    f.write("limit.txt", Buffer.alloc(limit, 120));
    f.write("small.txt", "a\nb");

    const opened = [];
    const originalOpen = fs.openSync;

    t.mock.method(fs, "openSync", function(file, ...args) {
        if (typeof file === "string") opened.push(file);
        return originalOpen.call(fs, file, ...args);
    });

    const output = f.list({ all: true });

    assertCount(output, "oversized.txt", null);
    assertCount(output, "limit.txt", 1);
    assertCount(output, "small.txt", 2);
    assert.ok(!opened.includes(oversized));

    assertCount(f.list({ path: "oversized.txt" }), "oversized.txt", null);
    assert.ok(!opened.includes(oversized));
});

test("Tree counting respects the aggregate byte budget and preserves all entries", t => {
    const f = fixture(t);
    const contents = Buffer.alloc(MAX_TREE_LINE_FILE_BYTES, 120);
    const capacity = contents.length + 1;
    const available = Math.floor(MAX_TREE_LINE_TOTAL_BYTES / capacity);

    for (let i = 0; i <= available; i++) {
        f.write(`file-${String(i).padStart(2, "0")}.txt`, contents);
    }

    f.write("z-small.txt", "small");

    let received = 0;
    let largestRequest = 0;
    const originalRead = fs.readSync;

    t.mock.method(fs, "readSync", function(fd, buffer, offset, length, position) {
        largestRequest = Math.max(largestRequest, length);
        const amount = originalRead.call(fs, fd, buffer, offset, length, position);
        received += amount;
        return amount;
    });

    const output = f.list({ all: true, maxEntries: 100 });

    for (let i = 0; i <= available; i++) {
        assertCount(output, `file-${String(i).padStart(2, "0")}.txt`, i < available ? 1 : null);
    }

    assertCount(output, "z-small.txt", 1);
    assert.equal(received, available * contents.length + 5);
    assert.ok(received <= MAX_TREE_LINE_TOTAL_BYTES);
    assert.ok(largestRequest <= 64 * 1024);
});

test("The file-attempt budget bounds even empty-file inspection", t => {
    const f = fixture(t);
    const file = f.write("empty.txt", "");
    const stat = fs.lstatSync(file, { bigint: true });

    let opens = 0;
    const originalOpen = fs.openSync;

    t.mock.method(fs, "openSync", function(target, ...args) {
        if (target === file) opens++;
        return originalOpen.call(fs, target, ...args);
    });

    const count = createTreeLineCounter();

    for (let i = 0; i < MAX_TREE_LINE_FILES; i++) {
        assert.equal(count(file, stat), 0);
    }

    assert.equal(count(file, stat), null);
    assert.equal(opens, MAX_TREE_LINE_FILES);

    // Every invocation receives a new budget.
    assert.equal(createTreeLineCounter()(file, stat), 0);
    assert.equal(opens, MAX_TREE_LINE_FILES + 1);
});

test("Unreadable file contents do not remove entries or fail the operation", t => {
    const f = fixture(t);
    const blocked = f.write("blocked.txt", "not readable");
    f.write("visible.txt", "one\ntwo");

    const originalOpen = fs.openSync;

    t.mock.method(fs, "openSync", function(file, ...args) {
        if (file === blocked) {
            const error = new Error("Simulated access denial");
            error.code = "EACCES";
            throw error;
        }
        return originalOpen.call(fs, file, ...args);
    });

    const output = f.list({ all: true });

    assertCount(output, "blocked.txt", null);
    assertCount(output, "visible.txt", 2);
});

test("Files that grow during counting do not publish partial counts", t => {
    const f = fixture(t);
    const file = f.write("growing.txt", "original");

    let changed = false;
    const originalRead = fs.readSync;

    t.mock.method(fs, "readSync", function(fd, buffer, offset, length, position) {
        if (!changed) {
            changed = true;
            fs.appendFileSync(file, "\nappended");
        }
        return originalRead.call(fs, fd, buffer, offset, length, position);
    });

    const output = f.list({ path: "growing.txt" });

    assert.equal(changed, true);
    assertCount(output, "growing.txt", null);
});

test("Directory symlinks and junctions are not opened for counting", t => {
    const f = fixture(t);
    const external = path.join(f.temporary, "external");

    fs.mkdirSync(external);
    fs.writeFileSync(path.join(external, "secret.txt"), "secret");
    fs.symlinkSync(external, path.join(f.root, "linked"),
        process.platform === "win32" ? "junction" : "dir");

    f.write("visible.txt", "visible");

    const opened = [];
    const originalOpen = fs.openSync;

    t.mock.method(fs, "openSync", function(file, ...args) {
        if (typeof file === "string") opened.push(file);
        return originalOpen.call(fs, file, ...args);
    });

    const output = f.list({ all: true, depth: 10 });

    assert.match(output, /LINK "linked" \[not followed\]/);
    assert.doesNotMatch(output, /secret\.txt/);
    assertCount(output, "visible.txt", 1);
    assert.deepEqual(opened, [path.join(f.root, "visible.txt")]);
});

test("Final file symlinks and changed file types are not counted", {
    skip: process.platform === "win32" ? "File symlink creation may require Windows privileges." : false
}, t => {
    const f = fixture(t);
    const file = f.write("target.txt", "original");
    const external = path.join(f.temporary, "outside.txt");

    fs.writeFileSync(external, "outside contents");

    const initial = fs.lstatSync(file, { bigint: true });

    fs.unlinkSync(file);
    fs.symlinkSync(external, file);

    assert.equal(createTreeLineCounter()(file, initial), null);

    const output = f.list({ path: "target.txt" });

    assert.match(output, /LINK "target.txt" \[not followed\]/);
    assert.doesNotMatch(output, /lines/);
});

test("Cancellation during counting propagates and closes the file descriptor", t => {
    const f = fixture(t);
    f.write("target.txt", "hello\nworld");

    let readStarted = false;
    let descriptor = null;
    let closed = false;

    const originalRead = fs.readSync;
    const originalClose = fs.closeSync;

    t.mock.method(fs, "readSync", function(fd, ...args) {
        descriptor = fd;
        readStarted = true;
        return originalRead.call(fs, fd, ...args);
    });

    t.mock.method(fs, "closeSync", function(fd) {
        if (fd === descriptor) closed = true;
        return originalClose.call(fs, fd);
    });

    const result = tree.run({ path: "target.txt" }, {
        ...f.context,
        checkpoint() {
            if (readStarted) throw new Error("Deadline exceeded during line counting");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded during line counting/);
    assert.equal(closed, true);
    assert.doesNotMatch(result.output, /FILE "target.txt"/);
});

test("Short reads preserve exact line counts and bounded read capacity", t => {
    const f = fixture(t);
    const file = f.write("short.txt", "a\r\nb\nc");
    const initial = fs.lstatSync(file, { bigint: true });
    const originalRead = fs.readSync;
    let received = 0;
    let calls = 0;

    t.mock.method(fs, "readSync", function(fd, buffer, offset, length, position) {
        calls++;
        const amount = originalRead.call(fs, fd, buffer, offset, Math.min(length, 2), position);
        received += amount;
        return amount;
    });

    assert.equal(createTreeLineCounter()(file, initial), 3);
    assert.equal(received, Number(initial.size));
    assert.ok(calls > 1);
});

test("Descriptor identity mismatch is rejected before reading file content", t => {
    const f = fixture(t);
    const file = f.write("changed.txt", "original");
    const initial = fs.lstatSync(file, { bigint: true });
    const originalStat = fs.fstatSync;
    const originalRead = fs.readSync;
    let exactIdentity = false;
    let reads = 0;

    t.mock.method(fs, "fstatSync", function(fd, options) {
        const stat = originalStat.call(fs, fd, options);
        exactIdentity = typeof stat.ino === "bigint";

        // The entire inode identity must match, even on Windows.
        stat.ino += 1n;
        return stat;
    });

    t.mock.method(fs, "readSync", function(...args) {
        reads++;
        return originalRead.apply(fs, args);
    });

    assert.equal(createTreeLineCounter()(file, initial), null);
    assert.equal(exactIdentity, true);
    assert.equal(reads, 0);
});