const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { readRawSnapshot, atomicWriteFile } = require("../agent/tools/file-utils");

const windowsOnly = { skip: process.platform !== "win32" };

function filesystemError(code) {
    return Object.assign(new Error(`Simulated filesystem error: ${code}`), { code });
}

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-rename-retry-"));
    const file = path.join(cwd, "target.txt");

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    fs.writeFileSync(file, "original");

    const original = readRawSnapshot(file);

    function publish(options = {}) {
        return atomicWriteFile(file, Buffer.from("replacement"), {
            original, expectedHash: original.hash, ...options
        });
    }

    function verifyContents(expected) {
        assert.equal(fs.readFileSync(file, "utf8"), expected);
        assert.deepEqual(fs.readdirSync(cwd), ["target.txt"]);
    }

    return { cwd, file, original, publish, verifyContents };
}

function mockWait(t, onWait = () => {}) {
    const delays = [];

    t.mock.method(Atomics, "wait", (_array, _index, _expected, delay) => {
        delays.push(delay);
        onWait(delay);
        return "timed-out";
    });

    return delays;
}

test("Windows atomic replacement retries transient rename failures", windowsOnly, t => {
    const f = fixture(t);
    const delays = mockWait(t);
    const realRename = fs.renameSync;
    const realRead = fs.readFileSync;
    let attempts = 0;
    let targetReads = 0;

    t.mock.method(fs, "readFileSync", function(target, ...args) {
        if (target === f.file) targetReads++;
        return realRead.call(fs, target, ...args);
    });

    t.mock.method(fs, "renameSync", function(source, destination) {
        assert.equal(destination, f.file);
        assert.equal(targetReads, attempts + 2);
        assert.equal(realRead.call(fs, destination, "utf8"), "original");
        assert.equal(realRead.call(fs, source, "utf8"), "replacement");

        attempts++;

        if (attempts === 1) throw filesystemError("EPERM");
        if (attempts === 2) throw filesystemError("EBUSY");

        return realRename.call(fs, source, destination);
    });

    const hash = f.publish();

    assert.equal(attempts, 3);
    assert.deepEqual(delays, [10, 25]);
    assert.equal(hash, readRawSnapshot(f.file).hash);
    f.verifyContents("replacement");
});

test("persistent Windows rename failures exhaust the bounded retry allowance", windowsOnly, t => {
    const f = fixture(t);
    const delays = mockWait(t);
    const failure = filesystemError("EACCES");
    let attempts = 0;

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw failure;
    });

    assert.throws(() => f.publish(), error => error === failure);

    assert.equal(attempts, 5);
    assert.deepEqual(delays, [10, 25, 50, 100]);
    f.verifyContents("original");
});

test("unrelated rename failures are never retried", t => {
    const f = fixture(t);
    const delays = mockWait(t);
    const failure = filesystemError("EIO");
    let attempts = 0;

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw failure;
    });

    assert.throws(() => f.publish(), error => error === failure);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, []);
    f.verifyContents("original");
});

test("concurrent destination changes prevent a subsequent rename attempt", windowsOnly, t => {
    const f = fixture(t);
    let attempts = 0;

    const delays = mockWait(t, () => {
        fs.writeFileSync(f.file, "external edit");
    });

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw filesystemError("EPERM");
    });

    assert.throws(() => f.publish(), /File changed during modification/);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, [10]);
    f.verifyContents("external edit");
});

test("an expired deadline prevents entering a rename retry delay", windowsOnly, t => {
    const f = fixture(t);
    const delays = mockWait(t);
    let attempts = 0;

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw filesystemError("EPERM");
    });

    assert.throws(() => f.publish({
        checkpoint() {
            if (attempts > 0) throw new Error("Deadline expired before retry");
        }
    }), /Deadline expired before retry/);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, []);
    f.verifyContents("original");
});

test("a deadline expiring during the retry delay prevents publication", windowsOnly, t => {
    const f = fixture(t);
    let attempts = 0;
    let expired = false;

    const delays = mockWait(t, () => {
        expired = true;
    });

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw filesystemError("EBUSY");
    });

    assert.throws(() => f.publish({
        checkpoint() {
            if (expired) throw new Error("Deadline expired during retry");
        }
    }), /Deadline expired during retry/);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, [10]);
    f.verifyContents("original");
});

test("an aborted signal prevents further rename attempts", windowsOnly, t => {
    const f = fixture(t);
    const controller = new AbortController();
    let attempts = 0;

    const delays = mockWait(t, () => {
        controller.abort(new Error("Cancelled during retry"));
    });

    t.mock.method(fs, "renameSync", () => {
        attempts++;
        throw filesystemError("EPERM");
    });

    assert.throws(() => f.publish({
        signal: controller.signal
    }), /Cancelled during retry/);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, [10]);
    f.verifyContents("original");
});

test("new-file hard-link publication is not subject to rename retries", t => {
    const f = fixture(t);
    const destination = path.join(f.cwd, "new.txt");
    const delays = mockWait(t);
    const failure = filesystemError("EPERM");
    let attempts = 0;

    t.mock.method(fs, "linkSync", () => {
        attempts++;
        throw failure;
    });

    assert.throws(() => atomicWriteFile(
        destination, Buffer.from("new content")
    ), error => error === failure);

    assert.equal(attempts, 1);
    assert.deepEqual(delays, []);
    assert.equal(fs.existsSync(destination), false);
    f.verifyContents("original");
});