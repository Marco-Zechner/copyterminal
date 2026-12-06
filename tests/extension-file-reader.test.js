const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { MAX_READ_BYTES, ExtensionFileError, readVerifiedFile } = require("../extensions/file-reader");

async function fixture(t) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "copyterminal-extension-reader-"));
    const directory = await fs.realpath(temporary);

    t.after(() => fs.rm(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    async function write(filename, contents) {
        await fs.writeFile(path.join(directory, filename), contents);
    }

    return { directory, write };
}

function errorCode(code) {
    return error => error instanceof ExtensionFileError && error.code === code;
}

test("Verified reading preserves arbitrary binary content exactly", async t => {
    const f = await fixture(t);
    const bytes = Buffer.from([0, 255, 254, 128, 10, 13, 65, 66, 0]);

    await f.write("artifact.bin", bytes);

    const result = await readVerifiedFile(f.directory, "artifact.bin", 1024);

    assert.ok(Buffer.isBuffer(result));
    assert.deepEqual(result, bytes);

    result[0] = 100;

    assert.deepEqual(await fs.readFile(path.join(f.directory, "artifact.bin")), bytes);
});

test("Verified reading enforces the configured byte limit including its exact boundary", async t => {
    const f = await fixture(t);
    const bytes = Buffer.from("0123456789");

    await f.write("example.txt", bytes);

    assert.deepEqual(await readVerifiedFile(f.directory, "example.txt", bytes.length), bytes);

    await assert.rejects(readVerifiedFile(f.directory, "example.txt", bytes.length - 1),
        errorCode("FILE_TOO_LARGE"));

    for (const limit of [-1, 0.5, Infinity, NaN, MAX_READ_BYTES + 1, "10", null]) {
        await assert.rejects(readVerifiedFile(f.directory, "example.txt", limit),
            /Invalid verified file byte limit/);
    }
});

test("Empty implementation files can be read explicitly without accepting empty required documents", async t => {
    const f = await fixture(t);

    await f.write("empty.js", "");

    await assert.rejects(readVerifiedFile(f.directory, "empty.js", 100), errorCode("EMPTY_FILE"));

    const result = await readVerifiedFile(f.directory, "empty.js", 0, { allowEmpty: true });

    assert.deepEqual(result, Buffer.alloc(0));
});

test("Verified reading rejects missing files, directories and directory junctions", async t => {
    const f = await fixture(t);

    await assert.rejects(readVerifiedFile(f.directory, "missing.txt", 100), errorCode("MISSING_FILE"));

    const target = path.join(f.directory, "target");
    const alias = path.join(f.directory, "alias");

    await fs.mkdir(target);

    await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir");

    for (const filename of ["target", "alias"]) {
        await assert.rejects(readVerifiedFile(f.directory, filename, 100), errorCode("INVALID_FILE_TYPE"));
    }
});

test("Verified reading accepts only a single portable filename", async t => {
    const f = await fixture(t);

    for (const filename of [
        "", ".", "..", "../secret.txt", "..\\secret.txt", "a/b", "a\\b",
        "file:stream", "file\0.txt", "file.", "file ", path.join(f.directory, "file.txt"),
        null, 123
    ]) {
        await assert.rejects(readVerifiedFile(f.directory, filename, 100), /Expected a single portable filename/);
    }

    await assert.rejects(readVerifiedFile("relative", "file.txt", 100), /Expected an absolute extension directory/);
});

test("Verified reading rejects directories redirected through filesystem aliases", async t => {
    const f = await fixture(t);
    const target = path.join(f.directory, "target");
    const alias = path.join(f.directory, "alias");

    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "example.txt"), "example");

    await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir");

    await assert.rejects(readVerifiedFile(alias, "example.txt", 100), errorCode("DIRECTORY_CHANGED"));
    assert.deepEqual(await readVerifiedFile(target, "example.txt", 100), Buffer.from("example"));
});

test("An ancestor directory redirected through a junction is rejected", async t => {
    const f = await fixture(t);
    const target = path.join(f.directory, "target");
    const child = path.join(target, "child");
    const alias = path.join(f.directory, "alias");

    await fs.mkdir(child, { recursive: true });
    await fs.writeFile(path.join(child, "example.txt"), "example");

    await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir");

    await assert.rejects(readVerifiedFile(path.join(alias, "child"), "example.txt", 100),
        errorCode("DIRECTORY_REDIRECTED"));
});