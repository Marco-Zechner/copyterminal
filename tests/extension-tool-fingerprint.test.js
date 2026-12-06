const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const {
    FINGERPRINT_VERSION,
    FINGERPRINT_LIMITS,
    fingerprintToolBundle
} = require("../extensions/tool-fingerprint");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-fingerprint-"));
    const root = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function write(relativePath, contents) {
        const location = path.join(root, relativePath);

        fs.mkdirSync(path.dirname(location), { recursive: true });
        fs.writeFileSync(location, contents);

        return location;
    }

    function mkdir(relativePath) {
        const location = path.join(root, relativePath);

        fs.mkdirSync(location, { recursive: true });

        return location;
    }

    return { root, write, mkdir };
}

function digest(value) {
    return createHash("sha256").update(value).digest("hex");
}

test("Bundle fingerprint is deterministic and independent of creation order and location", async t => {
    const first = fixture(t);
    const second = fixture(t);

    const files = [
        [".hidden", "hidden contents"],
        ["a/helper.cjs", "module.exports = 42;"],
        ["b.bin", Buffer.from([0, 255, 17, 128])],
        ["empty.txt", ""],
        ["extension.json", '{"version":1}'],
        ["help.md", "# Example\n世界\n"],
        ["index.cjs", 'throw new Error("Fingerprinting must never execute this file.");']
    ];

    for (const [name, value] of files) first.write(name, value);
    first.mkdir("a/empty");

    second.mkdir("a/empty");
    for (const [name, value] of [...files].reverse()) second.write(name, value);

    const a = await fingerprintToolBundle(first.root);
    const b = await fingerprintToolBundle(second.root);

    assert.notEqual(a.directory, b.directory);
    assert.equal(a.version, FINGERPRINT_VERSION);
    assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(a.fingerprint, b.fingerprint);
    assert.deepEqual(a.entries, b.entries);

    assert.deepEqual(a.entries.map(entry => entry.path), [
        ".hidden",
        "a",
        "a/empty",
        "a/helper.cjs",
        "b.bin",
        "empty.txt",
        "extension.json",
        "help.md",
        "index.cjs"
    ]);

    assert.equal(a.totalBytes, files.reduce((total, [, value]) =>
        total + Buffer.byteLength(value), 0));

    const binary = a.entries.find(entry => entry.path === "b.bin");
    const empty = a.entries.find(entry => entry.path === "empty.txt");

    assert.equal(binary.type, "file");
    assert.equal(binary.size, 4);
    assert.equal(binary.sha256, digest(files[2][1]));

    assert.equal(empty.size, 0);
    assert.equal(empty.sha256, digest(""));

    assert.ok(Object.isFrozen(a));
    assert.ok(Object.isFrozen(a.entries));
    assert.ok(a.entries.every(Object.isFrozen));
});

test("Version one fingerprint matches the documented canonical encoding", async t => {
    const f = fixture(t);
    const file = f.write("a.txt", "abc");

    if (process.platform !== "win32") fs.chmodSync(file, 0o644);

    const result = await fingerprintToolBundle(f.root);

    assert.deepEqual(result.entries, [{
        path: "a.txt",
        type: "file",
        size: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        executableMode: 0
    }]);

    assert.equal(result.fingerprint,
        "70600553f8ba873e2b868249e3b2945c76794e8cf736396949488d5f40b930cd");
});

test("Timestamp-only changes do not invalidate content identity", async t => {
    const f = fixture(t);
    const file = f.write("index.cjs", "module.exports = 1;");

    const before = await fingerprintToolBundle(f.root);

    fs.utimesSync(file, new Date("2020-01-01"), new Date("2021-01-01"));
    fs.utimesSync(f.root, new Date("2020-01-01"), new Date("2021-01-01"));

    const after = await fingerprintToolBundle(f.root);

    assert.equal(after.fingerprint, before.fingerprint);
    assert.deepEqual(after.entries, before.entries);
});

test("Same-size edits and physical newline changes alter bundle identity", async t => {
    const f = fixture(t);
    const file = f.write("index.cjs", "module.exports = 1;\n");

    const before = await fingerprintToolBundle(f.root);
    const previous = fs.statSync(file);

    f.write("index.cjs", "module.exports = 2;\n");
    fs.utimesSync(file, previous.atime, previous.mtime);

    const edited = await fingerprintToolBundle(f.root);

    assert.equal(edited.totalBytes, before.totalBytes);
    assert.notEqual(edited.fingerprint, before.fingerprint);

    f.write("index.cjs", "module.exports = 1;\r\n");

    const crlf = await fingerprintToolBundle(f.root);

    assert.notEqual(crlf.fingerprint, before.fingerprint);
    assert.notEqual(crlf.fingerprint, edited.fingerprint);

    f.write("index.cjs", "module.exports = 1;\n");

    assert.equal((await fingerprintToolBundle(f.root)).fingerprint, before.fingerprint);
});

test("Additions, removals, renames and empty directories affect the complete inventory", async t => {
    const f = fixture(t);
    const original = f.write("helpers/世界.cjs", "module.exports = 1;");

    const baseline = await fingerprintToolBundle(f.root);

    const hidden = f.write("helpers/.ignored", "dependency content");

    assert.notEqual((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);

    fs.unlinkSync(hidden);

    assert.equal((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);

    const renamed = path.join(f.root, "helpers", "renamed.cjs");

    fs.renameSync(original, renamed);

    const afterRename = await fingerprintToolBundle(f.root);

    assert.notEqual(afterRename.fingerprint, baseline.fingerprint);
    assert.equal(afterRename.totalBytes, baseline.totalBytes);

    fs.renameSync(renamed, original);

    assert.equal((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);

    const directory = f.mkdir("helpers/empty");

    assert.notEqual((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);

    fs.rmdirSync(directory);

    assert.equal((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);

    f.write("helpers/世界.cjs", "module.exports = 2;");

    assert.notEqual((await fingerprintToolBundle(f.root)).fingerprint, baseline.fingerprint);
});

test("Directory aliases and nested symbolic links fail closed", async t => {
    const f = fixture(t);
    const external = fixture(t);

    external.write("external.cjs", "module.exports = 1;");

    const link = path.join(f.root, "linked-directory");

    fs.symlinkSync(external.root, link,
        process.platform === "win32" ? "junction" : "dir");

    await assert.rejects(fingerprintToolBundle(f.root), /symbolic links/i);

    await assert.rejects(fingerprintToolBundle(link), /ordinary directory|alias|redirect/i);
});

test("File symbolic links are rejected rather than hashed through", {
    skip: process.platform === "win32" ? "File symlink creation may require Windows privileges." : false
}, async t => {
    const f = fixture(t);
    const target = f.write("target.txt", "external contents");

    fs.symlinkSync(target, path.join(f.root, "linked.txt"));

    await assert.rejects(fingerprintToolBundle(f.root), /symbolic links/i);
});

test("Special filesystem objects are rejected without opening them", {
    skip: process.platform === "win32" ? "POSIX named-pipe fixture." : false
}, async t => {
    const f = fixture(t);

    const result = spawnSync("mkfifo", [path.join(f.root, "pipe")], {
        encoding: "utf8", timeout: 5000
    });

    assert.equal(result.status, 0, result.stderr || result.error?.message);

    await assert.rejects(fingerprintToolBundle(f.root), /unsupported filesystem object/i);
});

test("Unsupported portable filenames fail closed", {
    skip: process.platform === "win32" ? "Windows disallows the fixture filename." : false
}, async t => {
    const f = fixture(t);

    f.write("unsupported\\name.txt", "contents");

    await assert.rejects(fingerprintToolBundle(f.root), /unsupported bundle filename/i);
});

test("Individual file byte limits are enforced before content reading", async t => {
    const f = fixture(t);

    f.write("large.bin", Buffer.alloc(17));

    await assert.rejects(fingerprintToolBundle(f.root, {
        limits: { maxFileBytes: 16 }
    }), /file exceeds its byte limit/i);

    const result = await fingerprintToolBundle(f.root, {
        limits: { maxFileBytes: 17 }
    });

    assert.equal(result.totalBytes, 17);
});

test("Aggregate limits include every file including hidden and nested files", async t => {
    const f = fixture(t);

    f.write(".hidden", "1234");
    f.write("nested/file.txt", "5678");

    await assert.rejects(fingerprintToolBundle(f.root, {
        limits: { maxTotalBytes: 7 }
    }), /total content byte limit/i);

    const result = await fingerprintToolBundle(f.root, {
        limits: { maxTotalBytes: 8 }
    });

    assert.equal(result.totalBytes, 8);
});

test("Entry and depth limits count empty directories as bundle contents", async t => {
    const f = fixture(t);

    f.mkdir("one/two");
    f.write("one/two/file.txt", "");

    await assert.rejects(fingerprintToolBundle(f.root, {
        limits: { maxEntries: 2 }
    }), /entry limit/i);

    await assert.rejects(fingerprintToolBundle(f.root, {
        limits: { maxDepth: 1 }
    }), /directory depth limit/i);

    const result = await fingerprintToolBundle(f.root, {
        limits: { maxEntries: 3, maxDepth: 2, maxTotalBytes: 0, maxFileBytes: 0 }
    });

    assert.equal(result.entries.length, 3);
    assert.equal(result.totalBytes, 0);
});

test("Invalid limits and relative directories cannot bypass resource bounds", async t => {
    const f = fixture(t);

    for (const limits of [
        null,
        [],
        { maxEntries: -1 },
        { maxDepth: 1.5 },
        { maxFileBytes: Infinity },
        { maxTotalBytes: FINGERPRINT_LIMITS.maxTotalBytes + 1 },
        { unlimited: true }
    ]) {
        await assert.rejects(fingerprintToolBundle(f.root, { limits }), /fingerprint limit/i);
    }

    await assert.rejects(fingerprintToolBundle("relative/path"), /absolute tool directory/i);

    assert.ok(Object.isFrozen(FINGERPRINT_LIMITS));
});

test("Cancellation before and during inventory prevents fingerprint publication", async t => {
    const f = fixture(t);

    f.write("one.txt", "first");
    f.write("two.txt", "second");

    const before = new AbortController();

    before.abort(new Error("Cancelled before fingerprinting."));

    await assert.rejects(fingerprintToolBundle(f.root, {
        signal: before.signal
    }), /cancelled before fingerprinting/i);

    const during = new AbortController();
    let calls = 0;

    await assert.rejects(fingerprintToolBundle(f.root, {
        signal: during.signal,
        checkpoint() {
            if (++calls === 5) during.abort(new Error("Cancelled during inventory."));
        }
    }), /cancelled during inventory/i);

    assert.equal(calls, 5);

    await assert.rejects(fingerprintToolBundle(f.root, {
        checkpoint() {
            throw new Error("Section checkpoint exceeded.");
        }
    }), /section checkpoint exceeded/i);

    assert.match((await fingerprintToolBundle(f.root)).fingerprint, /^[0-9a-f]{64}$/);
});

test("Changes observed during fingerprinting prevent publication of a mixed inventory", async t => {
    const f = fixture(t);

    f.write("changing.txt", "original");

    let revision = 0;

    // Change the file at every checkpoint, including between its
    // initial inventory observation and the verified content read.
    await assert.rejects(fingerprintToolBundle(f.root, {
        checkpoint() {
            f.write("changing.txt", "x".repeat(++revision));
        }
    }), /changed during fingerprinting|file changed/i);

    assert.ok(revision > 1);

    // Once the bundle is stable, fingerprinting is usable again.
    const stable = await fingerprintToolBundle(f.root);

    assert.equal(stable.entries[0].size, revision);
    assert.equal(stable.entries[0].sha256, digest("x".repeat(revision)));
});

test("POSIX executable permission changes affect the fingerprint", {
    skip: process.platform === "win32" ? "POSIX executable permission semantics." : false
}, async t => {
    const f = fixture(t);
    const file = f.write("helper.sh", "#!/bin/sh\nexit 0\n");

    fs.chmodSync(file, 0o644);

    const before = await fingerprintToolBundle(f.root);

    assert.equal(before.entries[0].executableMode, 0);

    fs.chmodSync(file, 0o755);

    const after = await fingerprintToolBundle(f.root);

    assert.equal(after.entries[0].executableMode, 0o111);
    assert.equal(after.entries[0].sha256, before.entries[0].sha256);
    assert.notEqual(after.fingerprint, before.fingerprint);

    fs.chmodSync(file, 0o644);

    assert.equal((await fingerprintToolBundle(f.root)).fingerprint, before.fingerprint);
});