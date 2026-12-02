const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");

const { captureFileReference, revalidateFileReference } = require("../agent/tools/file-reference");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-file-reference-"));
    const root = path.join(directory, "project");

    fs.mkdirSync(root);

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    function put(relative, bytes) {
        const file = path.join(root, relative);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);

        return file;
    }

    return { directory, root, put };
}

function hash(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

test("binary files retain their absolute path, size and exact byte hash", async t => {
    const f = fixture(t);
    const bytes = Buffer.from([0, 1, 2, 255, 0, 128, 10, 13]);
    const file = f.put("artifacts/test archive.zip", bytes);

    const reference = await captureFileReference("artifacts/test archive.zip", { cwd: f.root });

    assert.equal(reference.root, f.root);
    assert.equal(reference.path, file);
    assert.equal(reference.name, "test archive.zip");
    assert.equal(reference.size, bytes.length);
    assert.equal(reference.sha256, hash(bytes));
    assert.ok(Object.isFrozen(reference));
    assert.ok(Object.isFrozen(reference.identity));

    assert.equal(await revalidateFileReference(reference), reference);
    assert.deepEqual(fs.readFileSync(file), bytes);
});

test("files larger than the read buffer retain their complete byte hash", async t => {
    const f = fixture(t);
    const bytes = Buffer.alloc(3 * 1024 * 1024 + 17);

    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = i % 251;
    }

    f.put("large.bin", bytes);

    const reference = await captureFileReference("large.bin", { cwd: f.root });

    assert.equal(reference.size, bytes.length);
    assert.equal(reference.sha256, hash(bytes));
    assert.equal(await revalidateFileReference(reference), reference);
});

test("empty regular files are valid registration targets", async t => {
    const f = fixture(t);

    f.put("empty.txt", Buffer.alloc(0));

    const reference = await captureFileReference("empty.txt", { cwd: f.root });

    assert.equal(reference.size, 0);
    assert.equal(reference.sha256, hash(Buffer.alloc(0)));
    assert.equal(await revalidateFileReference(reference), reference);
});

test("absolute paths within the original execution root are accepted", async t => {
    const f = fixture(t);
    const file = f.put("Unicode # äöü file.txt", "contents");

    const reference = await captureFileReference(file, { cwd: f.root });

    assert.equal(reference.path, file);
    assert.equal(reference.name, "Unicode # äöü file.txt");
    assert.equal(await revalidateFileReference(reference), reference);
});

test("relative escapes and absolute paths outside the execution root are rejected", async t => {
    const f = fixture(t);
    const outside = path.join(f.directory, "outside.txt");

    fs.writeFileSync(outside, "outside");

    for (const candidate of ["../outside.txt", outside]) {
        await assert.rejects(
            captureFileReference(candidate, { cwd: f.root }),
            /outside the selected root/
        );
    }
});

test("missing files and directories cannot be registered", async t => {
    const f = fixture(t);

    fs.mkdirSync(path.join(f.root, "folder"));

    await assert.rejects(
        captureFileReference("missing.txt", { cwd: f.root }),
        /File not found/
    );

    await assert.rejects(
        captureFileReference("folder", { cwd: f.root }),
        /not a regular file/
    );
});

test("registration requires an explicit absolute execution root", async () => {
    for (const cwd of [undefined, "", ".", "relative-root"]) {
        await assert.rejects(
            captureFileReference("file.txt", { cwd }),
            /absolute execution root/
        );
    }
});

test("symbolic links and directory junctions cannot redirect file registration", async t => {
    const f = fixture(t);
    const directory = path.join(f.directory, "outside");

    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "file.txt"), "outside");

    fs.symlinkSync(
        directory,
        path.join(f.root, "linked"),
        process.platform === "win32" ? "junction" : "dir"
    );

    await assert.rejects(
        captureFileReference("linked/file.txt", { cwd: f.root }),
        /Symbolic link or junction/
    );
});

test("changes to registered contents prevent copying the stale reference", async t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    fs.writeFileSync(file, "changed contents");

    await assert.rejects(revalidateFileReference(reference), /changed|replaced/i);

    const updated = await captureFileReference("file.txt", { cwd: f.root });

    assert.equal(updated.sha256, hash(Buffer.from("changed contents")));
    assert.equal(await revalidateFileReference(updated), updated);
});

test("a replacement file with identical bytes does not inherit the original reference", async t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");
    const replacement = f.put("replacement.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    fs.unlinkSync(file);
    fs.renameSync(replacement, file);

    await assert.rejects(revalidateFileReference(reference), /changed|replaced/i);

    assert.equal(fs.readFileSync(file, "utf8"), "original");
});

test("deleting a registered file prevents subsequent validation", async t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    fs.unlinkSync(file);

    await assert.rejects(revalidateFileReference(reference), /File not found/);
});

test("a registered file cannot be redirected through a later directory junction", async t => {
    const f = fixture(t);

    f.put("artifacts/file.txt", "original");

    const reference = await captureFileReference("artifacts/file.txt", { cwd: f.root });

    const originalDirectory = path.join(f.root, "artifacts");
    const redirectedDirectory = path.join(f.directory, "redirected");

    fs.renameSync(originalDirectory, redirectedDirectory);

    fs.symlinkSync(
        redirectedDirectory,
        originalDirectory,
        process.platform === "win32" ? "junction" : "dir"
    );

    await assert.rejects(revalidateFileReference(reference), /Symbolic link or junction/);
});

test("registered paths remain bound to their original execution root", async t => {
    const f = fixture(t);

    f.put("file.txt", "original root");
    const otherRoot = path.join(f.directory, "other");

    fs.mkdirSync(otherRoot);
    fs.writeFileSync(path.join(otherRoot, "file.txt"), "different root");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    const validated = await revalidateFileReference(reference, { cwd: otherRoot });

    assert.equal(validated.root, f.root);
    assert.equal(validated.path, path.join(f.root, "file.txt"));
    assert.equal(validated.sha256, hash(Buffer.from("original root")));
});

test("registration observes cancellation before reading", async t => {
    const f = fixture(t);
    const controller = new AbortController();

    f.put("file.txt", "original");
    controller.abort(new Error("Registration cancelled"));

    await assert.rejects(
        captureFileReference("file.txt", { cwd: f.root, signal: controller.signal }),
        /Registration cancelled/
    );
});

test("registration observes cancellation during chunked file reading", async t => {
    const f = fixture(t);
    const controller = new AbortController();
    const bytes = Buffer.alloc(3 * 1024 * 1024, 42);
    const file = f.put("large.bin", bytes);

    let checkpoints = 0;

    await assert.rejects(
        captureFileReference("large.bin", {
            cwd: f.root,
            signal: controller.signal,
            checkpoint() {
                if (++checkpoints === 5) {
                    controller.abort(new Error("Cancelled during file reading"));
                }
            }
        }),
        /Cancelled during file reading/
    );

    assert.equal(checkpoints, 5);
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(fs.readdirSync(f.root), ["large.bin"]);

    const reference = await captureFileReference("large.bin", { cwd: f.root });

    assert.equal(reference.sha256, hash(bytes));
});

test("deadline checkpoints also protect later file-reference validation", async t => {
    const f = fixture(t);

    f.put("file.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    await assert.rejects(
        revalidateFileReference(reference, {
            checkpoint() {
                throw new Error("Clipboard validation deadline expired");
            }
        }),
        /Clipboard validation deadline expired/
    );
});

test("Windows alternate data stream paths are rejected", { skip: process.platform !== "win32" }, async t => {
    const f = fixture(t);

    f.put("file.txt", "original");

    await assert.rejects(
        captureFileReference("file.txt:stream", { cwd: f.root }),
        /Alternate data streams/
    );
});

test("references retain separate immutable path and handle identities", async t => {
    const f = fixture(t);
    const file = f.put("file.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });

    const pathStat = fs.lstatSync(file, { bigint: true });
    const handle = await fs.promises.open(file, "r");

    try {
        const handleStat = await handle.stat({ bigint: true });

        assert.ok(Object.isFrozen(reference.identity.path));
        assert.ok(Object.isFrozen(reference.identity.handle));

        assert.equal(reference.identity.path.dev, String(pathStat.dev));
        assert.equal(reference.identity.handle.dev, String(handleStat.dev));
        assert.equal(reference.identity.path.ino, String(pathStat.ino));
        assert.equal(reference.identity.handle.ino, String(handleStat.ino));

        assert.equal(reference.identity.path.ino, reference.identity.handle.ino);
    } finally {
        await handle.close();
    }

    assert.equal(await revalidateFileReference(reference), reference);
});

test("a changed handle device identifier invalidates an existing reference", async t => {
    const f = fixture(t);

    f.put("file.txt", "original");

    const reference = await captureFileReference("file.txt", { cwd: f.root });
    const realOpen = fs.promises.open;

    let statCalls = 0;
    let closeCalls = 0;

    t.mock.method(fs.promises, "open", async function (...args) {
        const handle = await realOpen.call(this, ...args);
        const realStat = handle.stat.bind(handle);
        const realClose = handle.close.bind(handle);

        handle.stat = async options => {
            const stat = await realStat(options);

            statCalls++;
            stat.dev += 1n;

            return stat;
        };

        handle.close = async () => {
            closeCalls++;
            return realClose();
        };

        return handle;
    });

    await assert.rejects(revalidateFileReference(reference), /changed|replaced/i);

    assert.equal(statCalls, 1);
    assert.equal(closeCalls, 1);
    assert.equal(fs.readFileSync(reference.path, "utf8"), "original");
});

test("a handle device identifier changing during hashing prevents registration", async t => {
    const f = fixture(t);

    f.put("file.txt", "original");

    const realOpen = fs.promises.open;

    let statCalls = 0;
    let closeCalls = 0;

    t.mock.method(fs.promises, "open", async function (...args) {
        const handle = await realOpen.call(this, ...args);
        const realStat = handle.stat.bind(handle);
        const realClose = handle.close.bind(handle);

        handle.stat = async options => {
            const stat = await realStat(options);

            if (++statCalls === 2) {
                stat.dev += 1n;
            }

            return stat;
        };

        handle.close = async () => {
            closeCalls++;
            return realClose();
        };

        return handle;
    });

    await assert.rejects(
        captureFileReference("file.txt", { cwd: f.root }),
        /changed|replaced/i
    );

    assert.equal(statCalls, 2);
    assert.equal(closeCalls, 1);
    assert.equal(fs.readFileSync(path.join(f.root, "file.txt"), "utf8"), "original");
});