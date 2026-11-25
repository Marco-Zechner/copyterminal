const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const patch = require("../agent/tools/patch");
const { encodeText, sha256, readTextSnapshot } = require("../agent/tools/file-utils");
const { validateToolResult } = require("../agent/tools/tool-result");

const diff = (...lines) => lines.join("\n");

function fixture(t, content = "alpha\nbeta\ngamma\n") {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-patch-"));
    const file = path.join(cwd, "target.txt");

    fs.writeFileSync(file, content);

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return {
        cwd,
        file,
        bytes: () => fs.readFileSync(file),
        text: () => fs.readFileSync(file, "utf8"),
        run(content, args = {}, context = {}) {
            return validateToolResult(patch.run({
                path: "target.txt", content, ...args
            }, {
                cwd, validCodeBlock: true, ...context
            }));
        },
        assertNoTemporaryFiles() {
            assert.deepEqual(fs.readdirSync(cwd), ["target.txt"]);
        }
    };
}

function assertSuccess(result) {
    assert.equal(result.ok, true, result.error);
    assert.equal(result.structuralPrefixChars, result.output.length);
    return result.output;
}

function assertFailure(result, pattern) {
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    assert.equal(result.structuralPrefixChars, result.output.length);
    return result.output;
}

test("patch atomically applies multiple hunks and reports exact line counts and hash", t => {
    const f = fixture(t, "a\nb\nc\nd\ne\n");

    const output = assertSuccess(f.run(diff(
        "@@ -1 +1,2 @@",
        "-a",
        "+A",
        "+extra",
        "@@ -4,2 +5 @@",
        "-d",
        "-e",
        "+D"
    )));

    assert.equal(f.text(), "A\nextra\nb\nc\nD\n");
    assert.match(output, /Patch applied: 2 hunks, 3 lines added, 3 lines removed/);
    assert.ok(output.includes(`SHA-256: ${sha256(f.bytes())}`));

    f.assertNoTemporaryFiles();
});

test("a failed later hunk leaves original file bytes and timestamp untouched", t => {
    const f = fixture(t);
    const before = f.bytes();
    const beforeStat = fs.statSync(f.file);

    const result = f.run(diff(
        "@@ -1 +1 @@",
        "-alpha",
        "+changed",
        "@@ -3 +3 @@",
        "-incorrect",
        "+changed again"
    ));

    assertFailure(result, /Removal mismatch.*line 3/);
    assert.deepEqual(f.bytes(), before);
    assert.equal(fs.statSync(f.file).mtimeMs, beforeStat.mtimeMs);

    f.assertNoTemporaryFiles();
});

test("expectedHash rejects stale snapshots and accepts the correct hash", t => {
    const f = fixture(t);
    const original = f.bytes();
    const source = diff("@@ -2 +2 @@", "-beta", "+updated");

    assertFailure(f.run(source, {
        expectedHash: "0".repeat(64)
    }), /Hash mismatch/);

    assert.deepEqual(f.bytes(), original);

    assertFailure(f.run(source, {
        expectedHash: "invalid hash"
    }), /64 hexadecimal characters/);

    assert.deepEqual(f.bytes(), original);

    assertSuccess(f.run(source, {
        expectedHash: sha256(original).toUpperCase()
    }));

    assert.equal(f.text(), "alpha\nupdated\ngamma\n");

    f.assertNoTemporaryFiles();
});

test("dry run validates the entire patch and reports the exact proposed hash", t => {
    const f = fixture(t);
    const original = f.bytes();
    const beforeStat = fs.statSync(f.file);

    const source = diff("@@ -2 +2 @@", "-beta", "+updated");

    const output = assertSuccess(f.run(source, {
        dryRun: "true",
        expectedHash: sha256(original)
    }));

    assert.match(output, /Dry run: 1 hunks, 1 lines added, 1 lines removed/);
    assert.match(output, /No file changes/);
    assert.ok(output.includes(`Current SHA-256: ${sha256(original)}`));

    const proposed = sha256(Buffer.from("alpha\nupdated\ngamma\n"));

    assert.ok(output.includes(`Proposed SHA-256: ${proposed}`));
    assert.deepEqual(f.bytes(), original);
    assert.equal(fs.statSync(f.file).mtimeMs, beforeStat.mtimeMs);

    f.assertNoTemporaryFiles();

    const applied = assertSuccess(f.run(source, {
        expectedHash: sha256(original)
    }));

    assert.ok(applied.includes(`SHA-256: ${proposed}`));
    assert.equal(sha256(f.bytes()), proposed);
});

test("dry run rejects invalid hunks and hash mismatches without writing", t => {
    const f = fixture(t);
    const before = f.bytes();

    const invalid = diff(
        "@@ -1 +1 @@",
        "-alpha",
        "+changed",
        "@@ -3 +3 @@",
        "-wrong",
        "+new"
    );

    assertFailure(f.run(invalid, { dryRun: true }), /Removal mismatch/);

    assertFailure(f.run(diff("@@ -1 +1 @@", "-alpha", "+new"), {
        dryRun: true,
        expectedHash: "0".repeat(64)
    }), /Hash mismatch/);

    assert.deepEqual(f.bytes(), before);

    f.assertNoTemporaryFiles();
});

test("patch preserves supported encodings, BOMs, line endings and final-newline conventions", t => {
    const f = fixture(t);

    const formats = [
        { encoding: "utf8", bom: Buffer.alloc(0) },
        { encoding: "utf8", bom: Buffer.from([0xef, 0xbb, 0xbf]) },
        { encoding: "utf16le", bom: Buffer.from([0xff, 0xfe]) },
        { encoding: "utf16be", bom: Buffer.from([0xfe, 0xff]) }
    ];

    for (const format of formats) {
        for (const eol of ["\n", "\r\n", "\r"]) {
            for (const finalNewline of [false, true]) {
                const originalText = ["first", "old", "last"].join(eol) + (finalNewline ? eol : "");
                const expectedText = ["first", "Grüße 😀", "last"].join(eol) + (finalNewline ? eol : "");

                fs.writeFileSync(f.file, encodeText(originalText, format));

                const original = readTextSnapshot(f.file);

                assertSuccess(f.run(diff("@@ -2 +2 @@", "-old", "+Grüße 😀"), {
                    expectedHash: original.hash
                }));

                const updated = readTextSnapshot(f.file);

                assert.deepEqual(f.bytes(), encodeText(expectedText, format));
                assert.equal(updated.encoding, original.encoding);
                assert.deepEqual(updated.bom, original.bom);
                assert.equal(updated.eol, original.eol);
                assert.equal(updated.hasFinalNewline, finalNewline);
                assert.equal(updated.mixedEndings, false);
            }
        }
    }

    f.assertNoTemporaryFiles();
});

test("empty files can receive content and all file lines can be removed", t => {
    const f = fixture(t, "");

    assertSuccess(f.run(diff(
        "@@ -0,0 +1,2 @@",
        "+first",
        "+second"
    )));

    assert.equal(f.text(), "first\nsecond");

    assertSuccess(f.run(diff(
        "@@ -1,2 +0,0 @@",
        "-first",
        "-second",
        "\\ No newline at end of file"
    )));

    assert.equal(f.bytes().length, 0);

    f.assertNoTemporaryFiles();
});

test("byte-identical patches do not replace the target file", t => {
    const f = fixture(t);
    const before = f.bytes();
    const beforeStat = fs.statSync(f.file);

    const output = assertSuccess(f.run(diff("@@ -2 +2 @@", "-beta", "+beta")));

    assert.match(output, /File unchanged: patch produced identical bytes/);
    assert.deepEqual(f.bytes(), before);
    assert.equal(fs.statSync(f.file).mtimeMs, beforeStat.mtimeMs);

    f.assertNoTemporaryFiles();
});

test("missing payloads, invalid dryRun arguments and malformed patches fail safely", t => {
    const f = fixture(t);
    const before = f.bytes();
    const valid = diff("@@ -2 +2 @@", "-beta", "+new");

    assertFailure(f.run(valid, {}, {
        validCodeBlock: false
    }), /Missing or invalid code block/);

    assertFailure(f.run(undefined), /nonempty text/);
    assertFailure(f.run(""), /nonempty text/);
    assertFailure(f.run(valid, { dryRun: "maybe" }), /dryRun must be true or false/);
    assertFailure(f.run("not a diff"), /Expected a unified diff hunk header/);

    assert.deepEqual(f.bytes(), before);

    f.assertNoTemporaryFiles();
});

test("mixed line endings, binary content and invalid encoded additions are rejected", t => {
    const f = fixture(t);

    const invalidFiles = [
        {
            bytes: Buffer.from("alpha\r\nbeta\ngamma\r\n"),
            error: /Mixed line endings/
        },
        {
            bytes: Buffer.from([0x61, 0x00, 0x62]),
            error: /Binary files/
        },
        {
            bytes: Buffer.from([0xc0, 0xaf]),
            error: /invalid text encoding/i
        }
    ];

    for (const { bytes, error } of invalidFiles) {
        fs.writeFileSync(f.file, bytes);

        assertFailure(f.run(diff("@@ -1 +1 @@", "-alpha", "+updated")), error);
        assert.deepEqual(f.bytes(), bytes);
    }

    fs.writeFileSync(f.file, "alpha\n");

    const original = f.bytes();

    assertFailure(f.run(diff("@@ -1 +1 @@", "-alpha", "+bad\0text")), /NUL/);
    assertFailure(f.run(diff("@@ -1 +1 @@", "-alpha", "+\ud800")), /invalid Unicode/);

    assert.deepEqual(f.bytes(), original);

    f.assertNoTemporaryFiles();
});

test("patch requires an existing target inside the selected root", t => {
    const f = fixture(t);
    const source = diff("@@ -1 +1 @@", "-alpha", "+updated");
    const original = f.bytes();

    assertFailure(f.run(source, { path: "missing.txt" }), /File not found/);
    assertFailure(f.run(source, { path: "../outside.txt" }), /outside the selected root/);
    assertFailure(f.run(source, { path: "" }), /Missing path/);

    assert.deepEqual(f.bytes(), original);

    f.assertNoTemporaryFiles();
});

test("cancellation before and during patch validation leaves the file unchanged", t => {
    const original = Array.from({ length: 5000 }, (_, i) => `line-${i}`).join("\n") + "\n";
    const f = fixture(t, original);
    const source = diff("@@ -5000 +5000 @@", "-line-4999", "+changed");

    const controller = new AbortController();

    controller.abort(new Error("Expected cancellation"));

    assertFailure(f.run(source, {}, {
        signal: controller.signal
    }), /Expected cancellation/);

    let checkpoints = 0;

    assertFailure(f.run(source, {}, {
        checkpoint() {
            if (++checkpoints === 10) throw new Error("Cancelled during validation");
        }
    }), /Cancelled during validation/);

    assert.equal(f.text(), original);

    f.assertNoTemporaryFiles();
});

test("concurrent file changes are detected for application, dry run and byte-identical patches", t => {
    const f = fixture(t);

    for (const mode of ["apply", "dry-run", "identical"]) {
        const original = "alpha\nbeta\ngamma\n";
        const external = "File modified by another operation.\n";

        fs.writeFileSync(f.file, original);

        let checkpoints = 0;

        const source = diff(
            "@@ -2 +2 @@",
            "-beta",
            mode === "identical" ? "+beta" : "+updated"
        );

        const result = f.run(source, {
            dryRun: mode === "dry-run",
            expectedHash: sha256(Buffer.from(original))
        }, {
            checkpoint() {
                if (++checkpoints === 3) fs.writeFileSync(f.file, external);
            }
        });

        assertFailure(result, /File changed during modification/);
        assert.equal(f.text(), external);

        f.assertNoTemporaryFiles();
    }
});