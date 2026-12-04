const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { sameDirectory, containsDirectory, verifyRoot, createRootAuthorization } = require("../allowed-roots");
const { resolveFile, inspectFilePath, readRawSnapshot, atomicWriteFile } = require("../agent/tools/file-utils");
const { walkDirectory } = require("../agent/tools/directory-utils");
const { captureFileReference, revalidateFileReference } = require("../agent/tools/file-reference");
const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");

const linuxOnly = { skip: process.platform !== "linux" };

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-linux-fs-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    return fs.realpathSync.native(temporary);
}

test("Linux root authorization distinguishes case-sensitive sibling directories", linuxOnly, t => {
    const root = fixture(t);
    const first = path.join(root, "Project");
    const second = path.join(root, "project");

    fs.mkdirSync(first);
    fs.mkdirSync(second);

    const child = path.join(first, "child");
    fs.mkdirSync(child);

    assert.equal(sameDirectory(first, second), false);
    assert.equal(containsDirectory(first, second), false);
    assert.equal(containsDirectory(first, child), true);
    assert.equal(verifyRoot(first, first), first);

    assert.throws(() => verifyRoot(first, second), /Root verification failed/);

    const authorization = createRootAuthorization({ config: { load: () => [] } });

    authorization.grantTemporary(first);

    assert.equal(authorization.resolveSwitch(child), child);
    assert.throws(() => authorization.resolveSwitch(second), /Root switch denied/);
    assert.throws(() => resolveFile("../project/file.txt", first), /outside the selected root/);
});

test("Linux file tools preserve literal backslashes and colons in filenames", linuxOnly, async t => {
    const root = fixture(t);
    const directoryName = "folder\\literal:colon";
    const directory = path.join(root, directoryName);
    const fileName = "file\\literal:colon.txt";
    const file = path.join(directory, fileName);
    const relative = `${directoryName}/${fileName}`;

    fs.mkdirSync(directory);

    const bytes = Buffer.from("Linux filename test\n");
    const resolved = resolveFile(relative, root);

    assert.equal(resolved, file);

    atomicWriteFile(resolved, bytes);

    assert.deepEqual(readRawSnapshot(file).bytes, bytes);

    const visited = [];

    walkDirectory(root, { all: true }, entry => {
        visited.push(entry.relativePath);
        return 1;
    });

    assert.ok(visited.includes(directoryName));
    assert.ok(visited.includes(relative));

    const result = tree.run({ path: directoryName, all: true }, { cwd: root });

    assert.equal(result.ok, true, result.error);
    assert.ok(result.output.includes(`ROOT ${JSON.stringify(directoryName)}/`), result.output);
    assert.ok(result.output.includes(`FILE ${JSON.stringify(fileName)}`), result.output);

    const reference = await captureFileReference(relative, { cwd: root });

    assert.equal(reference.path, file);
    assert.equal(reference.name, fileName);
    assert.equal(await revalidateFileReference(reference), reference);
});

test("Linux atomic replacement preserves executable and ordinary permission bits", linuxOnly, t => {
    const root = fixture(t);
    const file = path.join(root, "script.sh");

    fs.writeFileSync(file, "#!/usr/bin/env bash\nprintf 'before\\n'\n");
    fs.chmodSync(file, 0o751);

    const original = readRawSnapshot(file);
    const bytes = Buffer.from("#!/usr/bin/env bash\nprintf 'after\\n'\n");

    atomicWriteFile(file, bytes, { original, expectedHash: original.hash });

    assert.equal(fs.statSync(file).mode & 0o777, 0o751);
    assert.deepEqual(fs.readFileSync(file), bytes);
});

test("Linux file tools reject named pipes without reading them", linuxOnly, async t => {
    const root = fixture(t);
    const fifo = path.join(root, "named-pipe");

    const creation = spawnSync("mkfifo", [fifo], { encoding: "utf8", timeout: 5000 });

    if (creation.error) throw creation.error;

    assert.equal(creation.status, 0, creation.stderr);
    assert.equal(fs.lstatSync(fifo).isFIFO(), true);

    assert.throws(() => inspectFilePath(fifo), /not a regular file/);
    assert.throws(() => readRawSnapshot(fifo), /not a regular file/);
    assert.throws(() => atomicWriteFile(fifo, Buffer.from("unexpected")), /not a regular file/);

    await assert.rejects(captureFileReference("named-pipe", { cwd: root }), /not a regular file/);

    const treeResult = tree.run({ path: "named-pipe" }, { cwd: root });
    const searchResult = search.run({ path: "named-pipe", query: "unexpected" }, { cwd: root });

    assert.equal(treeResult.ok, false);
    assert.equal(searchResult.ok, false);
    assert.equal(fs.lstatSync(fifo).isFIFO(), true);
});