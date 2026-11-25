const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const { walkDirectory } = require("../agent/tools/directory-utils");
const { readRawSnapshot, atomicWriteFile } = require("../agent/tools/file-utils");

const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");
const deleteTool = require("../agent/tools/delete");
const agent = require("../agent");

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-fs-cancellation-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

test("directory traversal stops before visiting another entry after cancellation", t => {
    const cwd = fixture(t);

    fs.writeFileSync(path.join(cwd, "a.txt"), "a");
    fs.writeFileSync(path.join(cwd, "b.txt"), "b");
    fs.writeFileSync(path.join(cwd, "c.txt"), "c");

    let cancelled = false;
    const visited = [];

    assert.throws(() => walkDirectory(cwd, {
        all: true,
        checkpoint() {
            if (cancelled) throw new Error("Deadline exceeded");
        }
    }, entry => {
        visited.push(entry.name);
        cancelled = true;
        return 1;
    }), /Deadline exceeded/);

    assert.deepEqual(visited, ["a.txt"]);
});

test("tree and search reject already-aborted operations", t => {
    const cwd = fixture(t);
    const controller = new AbortController();

    controller.abort(new Error("Cancelled before scanning"));

    const context = { cwd, signal: controller.signal };

    for (const result of [
        tree.run({ path: "." }, context),
        search.run({ path: ".", query: "hello" }, context)
    ]) {
        assert.equal(result.ok, false);
        assert.match(result.error, /Cancelled before scanning/);
    }
});

test("search does not swallow cancellation after reading a file", t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, "hello\n".repeat(1000));

    let fileRead = false;
    const originalRead = fs.readFileSync;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        const result = originalRead.call(fs, target, ...args);

        if (target === file) fileRead = true;

        return result;
    });

    const result = search.run({ path: "target.txt", query: "hello" }, {
        cwd,
        checkpoint() {
            if (fileRead) throw new Error("Deadline exceeded during file read");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded during file read/);
    assert.doesNotMatch(result.output, /SUMMARY/);
});

test("atomic overwrite checks cancellation after the final hash recheck", t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, "original");

    const original = readRawSnapshot(file);
    const originalRead = fs.readFileSync;
    let targetReads = 0;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        const result = originalRead.call(fs, target, ...args);

        if (target === file) targetReads++;

        return result;
    });

    assert.throws(() => atomicWriteFile(file, Buffer.from("changed"), {
        original,
        checkpoint() {
            if (targetReads >= 2) throw new Error("Deadline exceeded before publication");
        }
    }), /Deadline exceeded before publication/);

    assert.equal(originalRead.call(fs, file, "utf8"), "original");
    assert.deepEqual(fs.readdirSync(cwd), ["target.txt"]);
});

test("cancelled new-file publication removes its temporary file", t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "new.txt");

    let synced = false;
    const originalSync = fs.fsyncSync;

    t.mock.method(fs, "fsyncSync", function(fd) {
        originalSync.call(fs, fd);
        synced = true;
    });

    assert.throws(() => atomicWriteFile(file, Buffer.from("new content"), {
        checkpoint() {
            if (synced) throw new Error("Deadline exceeded before publication");
        }
    }), /Deadline exceeded before publication/);

    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(fs.readdirSync(cwd), []);
});

test("delete checks cancellation after its final hash recheck", t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, "original");

    const originalRead = fs.readFileSync;
    let targetReads = 0;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        const result = originalRead.call(fs, target, ...args);

        if (target === file) targetReads++;

        return result;
    });

    const result = deleteTool.run({ path: "target.txt" }, {
        cwd,
        checkpoint() {
            if (targetReads >= 2) throw new Error("Deadline exceeded before deletion");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded before deletion/);
    assert.equal(originalRead.call(fs, file, "utf8"), "original");
});

test("actual Agent tree traversal observes deadlines while the timer is blocked", async t => {
    const cwd = fixture(t);

    fs.mkdirSync(path.join(cwd, "nested"));
    fs.writeFileSync(path.join(cwd, "nested", "target.txt"), "hello");

    const originalReadDirectory = fs.readdirSync;
    const opened = [];

    t.mock.method(fs, "readdirSync", function(directory, ...args) {
        if (directory === cwd) {
            const until = performance.now() + 150;

            while (performance.now() < until) {}
        }

        if (directory === cwd || directory === path.join(cwd, "nested")) {
            opened.push(directory);
        }

        return originalReadDirectory.call(fs, directory, ...args);
    });

    const parsed = agent.parse([
        "@agent-start",
        "~~:section timeout=100",
        '~~:tree path="." all=true depth=10',
        "~~:echo MUST-NOT-RUN",
        "@agent-end"
    ].join("\n"));

    assert.equal(parsed.ok, true, parsed.error);

    const events = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: parsed.cleanedInput,
            cwd,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.signal, "timeout");
    assert.deepEqual(opened, [cwd]);

    assert.deepEqual(
        events.filter(event => event.event === "tool-end").map(event => event.status),
        ["interrupted", "skipped"]
    );
});

test("read rejects an already-aborted operation", t => {
    const cwd = fixture(t);
    const read = require("../agent/tools/read");

    fs.writeFileSync(path.join(cwd, "target.txt"), "original");

    const controller = new AbortController();
    controller.abort(new Error("Cancelled before read"));

    const result = read.run({ path: "target.txt" }, { cwd, signal: controller.signal });

    assert.equal(result.ok, false);
    assert.match(result.error, /Cancelled before read/);
});

test("read checks cancellation after taking a file snapshot", t => {
    const cwd = fixture(t);
    const read = require("../agent/tools/read");
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, "original");

    const originalRead = fs.readFileSync;
    let fileRead = false;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        const result = originalRead.call(fs, target, ...args);

        if (target === file) fileRead = true;

        return result;
    });

    const result = read.run({ path: "target.txt" }, {
        cwd,
        checkpoint() {
            if (fileRead) throw new Error("Deadline exceeded during snapshot");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded during snapshot/);
    assert.doesNotMatch(result.output, /Content \(start=/);
});

test("exact replacement checks cancellation during match enumeration", t => {
    const cwd = fixture(t);
    const replace = require("../agent/tools/replace");
    const file = path.join(cwd, "target.txt");
    const original = "old ".repeat(8192);

    fs.writeFileSync(file, original);

    let checkpoints = 0;

    const result = replace.run({
        path: "target.txt",
        oldContent: "old",
        newContent: "new",
        count: 0
    }, {
        cwd,
        checkpoint() {
            if (++checkpoints === 12) throw new Error("Deadline exceeded during matching");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded during matching/);
    assert.equal(checkpoints, 12);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.deepEqual(fs.readdirSync(cwd), ["target.txt"]);
});

test("whitespace-insensitive dry runs check cancellation during normalization", t => {
    const cwd = fixture(t);
    const replace = require("../agent/tools/replace");
    const file = path.join(cwd, "target.txt");
    const original = "    old  content\n".repeat(8192);

    fs.writeFileSync(file, original);

    let checkpoints = 0;

    const result = replace.run({
        path: "target.txt",
        oldContent: "old content",
        newContent: "new content",
        whitespaceInsensitive: true,
        dryRun: true
    }, {
        cwd,
        checkpoint() {
            if (++checkpoints === 45) throw new Error("Deadline exceeded during normalization");
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /Deadline exceeded during normalization/);
    assert.equal(checkpoints, 45);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.doesNotMatch(result.output, /Dry run:.*proposed replacements/);
});

test("write and overwrite-lines reject cancellation before reading existing files", t => {
    const cwd = fixture(t);
    const write = require("../agent/tools/write");
    const overwriteLines = require("../agent/tools/overwrite-lines");
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, "original");

    const originalRead = fs.readFileSync;
    let targetReads = 0;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        if (target === file) targetReads++;

        return originalRead.call(fs, target, ...args);
    });

    const controller = new AbortController();
    controller.abort(new Error("Cancelled before modification"));

    const context = { cwd, signal: controller.signal, validCodeBlock: true };

    const results = [
        write.run({ path: "target.txt", overwrite: true, content: "changed" }, context),
        overwriteLines.run({ path: "target.txt", start: 0, endExclude: 1, content: "changed" }, context)
    ];

    for (const result of results) {
        assert.equal(result.ok, false);
        assert.match(result.error, /Cancelled before modification/);
    }

    assert.equal(targetReads, 0);
    assert.equal(originalRead.call(fs, file, "utf8"), "original");
});