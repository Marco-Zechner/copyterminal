const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const agent = require("../agent");
const copyFile = require("../agent/tools/copy-file");
const { revalidateFileReference } = require("../agent/tools/file-reference");

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-copy-file-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    function put(name, content) {
        const file = path.join(cwd, name);
        fs.writeFileSync(file, content);
        return file;
    }

    return { cwd, put };
}

function batch(...lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

async function execute(cwd, lines, { consumer = true } = {}) {
    const registrations = [];
    const output = [];

    const exit = await new Promise((resolve, reject) => {
        const result = agent.run({
            input: batch(...lines),
            cwd,
            onFileRegistered: consumer ? reference => registrations.push(reference) : undefined,
            onOutput: (text, metadata) => output.push({ text, metadata }),
            onExit: resolve
        });

        if (!result.ok) reject(new Error(result.error));
    });

    return {
        exit, registrations, output,
        text: output.map(entry => entry.text).join("")
    };
}

test("copy-file parses a quoted path without a payload fence", () => {
    const result = agent.parse(batch('~~:copy-file path="artifacts/test archive.zip"'));

    assert.equal(result.ok, true, result.error);

    const module = result.modules.find(module => module.type === "copy-file");

    assert.deepEqual(module.args, { path: "artifacts/test archive.zip" });
});

test("copy-file rejects missing, empty, duplicate and unsupported arguments", () => {
    for (const invocation of [
        "~~:copy-file",
        '~~:copy-file path=""',
        '~~:copy-file path="   "',
        '~~:copy-file path="a" path="b"',
        '~~:copy-file path="a" overwrite=true',
        '~~:copy-file file="a"'
    ]) {
        const result = agent.parse(batch(invocation));

        assert.equal(result.ok, false, invocation);
    }
});

test("copy-file returns a trusted binary file reference without modifying bytes", async t => {
    const f = fixture(t);
    const bytes = Buffer.from([0, 1, 255, 13, 10, 128]);
    const file = f.put("archive.zip", bytes);

    const result = await copyFile.run({ path: "archive.zip" }, { cwd: f.cwd });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.fileReference.path, file);
    assert.equal(result.fileReference.size, bytes.length);
    assert.equal(result.fileReference.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(await revalidateFileReference(result.fileReference), result.fileReference);
    assert.match(result.output, /Registered archive\.zip/);
    assert.deepEqual(fs.readFileSync(file), bytes);
});

test("direct tool invocation also rejects unsupported arguments", async t => {
    const f = fixture(t);

    f.put("file.txt", "original");

    for (const args of [{}, { path: "" }, { path: 123 }, { path: "file.txt", extra: true }]) {
        const result = await copyFile.run(args, { cwd: f.cwd });

        assert.equal(result.ok, false);
        assert.equal(result.fileReference, undefined);
        assert.match(result.error, /exactly one nonempty path/);
    }
});

test("failed file registration does not produce a reference", async t => {
    const f = fixture(t);

    const result = await copyFile.run({ path: "missing.zip" }, { cwd: f.cwd });

    assert.equal(result.ok, false);
    assert.equal(result.fileReference, undefined);
    assert.match(result.error, /File not found/);
});

test("Agent execution delivers successful registration to its consumer", async t => {
    const f = fixture(t);
    const file = f.put("artifact.zip", "test data");

    const result = await execute(f.cwd, [
        '~~:copy-file path="artifact.zip"',
        "~~:echo subsequent-operation"
    ]);

    assert.equal(result.exit.code, 0);
    assert.equal(result.registrations.length, 1);
    assert.equal(result.registrations[0].path, file);
    assert.match(result.text, /subsequent-operation/);
});

test("registration survives a zero-character processed output budget", async t => {
    const f = fixture(t);
    const file = f.put("artifact.zip", "test data");

    const result = await execute(f.cwd, [
        "~~:section maxOutputChars=0",
        '~~:copy-file path="artifact.zip"'
    ]);

    assert.equal(result.exit.code, 0);
    assert.equal(result.registrations.length, 1);
    assert.equal(result.registrations[0].path, file);
});

test("multiple successful registrations are delivered in execution order", async t => {
    const f = fixture(t);
    const first = f.put("first.zip", "first");
    const second = f.put("second.zip", "second");

    const result = await execute(f.cwd, [
        '~~:copy-file path="first.zip"',
        '~~:copy-file path="second.zip"'
    ]);

    assert.equal(result.exit.code, 0);
    assert.deepEqual(result.registrations.map(reference => reference.path), [first, second]);
});

test("failed registration does not overwrite an earlier successful reference", async t => {
    const f = fixture(t);
    const file = f.put("first.zip", "first");

    const result = await execute(f.cwd, [
        "~~:section error=continue-next-tool",
        '~~:copy-file path="first.zip"',
        '~~:copy-file path="missing.zip"',
        "~~:echo continued-after-failure"
    ]);

    assert.equal(result.exit.code, 1);
    assert.equal(result.registrations.length, 1);
    assert.equal(result.registrations[0].path, file);
    assert.match(result.text, /continued-after-failure/);
});

test("unsupported execution environments cannot silently discard registrations", async t => {
    const f = fixture(t);

    f.put("artifact.zip", "test data");

    const result = await execute(f.cwd, [
        '~~:copy-file path="artifact.zip"'
    ], { consumer: false });

    assert.equal(result.exit.code, 1);
    assert.deepEqual(result.registrations, []);
    assert.match(result.text, /File registration is unavailable in this execution environment/);
});

test("cancelled file registration returns no reference", async t => {
    const f = fixture(t);
    const controller = new AbortController();

    f.put("artifact.zip", "test data");
    controller.abort(new Error("Registration cancelled"));

    const result = await copyFile.run({ path: "artifact.zip" }, {
        cwd: f.cwd, signal: controller.signal
    });

    assert.equal(result.ok, false);
    assert.equal(result.fileReference, undefined);
    assert.match(result.error, /Registration cancelled/);
});