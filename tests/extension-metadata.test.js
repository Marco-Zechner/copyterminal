const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { discoverExtensionRoot } = require("../extensions/discovery");
const {
    MAX_MANIFEST_BYTES, MAX_ID_LENGTH, MAX_DEFINITION_DEPTH,
    MAX_DEFINITION_NODES, REQUIRED_DOCUMENTS, validateManifest, validateExtensionCandidate
} = require("../extensions/metadata");

function manifest(kind = "tools", id = "example", definition = {}) {
    return { version: 1, kind, id, definition };
}

function fixture(t, kind = "tools") {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-metadata-"));
    const root = path.join(fs.realpathSync.native(temporary), "extensions");
    const directory = path.join(root, "example");
    const manifestPath = path.join(directory, "extension.json");

    fs.mkdirSync(directory, { recursive: true });

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function writeManifest(value) {
        fs.writeFileSync(manifestPath, JSON.stringify(value));
    }

    writeManifest(manifest(kind));

    for (const filename of REQUIRED_DOCUMENTS[kind]) {
        fs.writeFileSync(path.join(directory, filename), `# ${filename}\nExample content.`);
    }

    async function discover() {
        const result = await discoverExtensionRoot(kind, root);

        assert.equal(result.complete, true);
        assert.equal(result.candidates.length, 1);

        return result.candidates[0];
    }

    async function validate() {
        return validateExtensionCandidate(await discover());
    }

    return { temporary, root, directory, manifestPath, writeManifest, discover, validate };
}

function assertInvalid(result, code, file = "extension.json") {
    assert.equal(result.status, "invalid");
    assert.equal(result.manifest, null);
    assert.deepEqual(result.documents, []);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].code, code);
    assert.equal(result.diagnostics[0].file, file);
    assert.equal(Object.isFrozen(result.diagnostics[0]), true);
}

test("All extension types use the same common metadata contract", async t => {
    for (const kind of Object.keys(REQUIRED_DOCUMENTS)) {
        const f = fixture(t, kind);
        const result = await f.validate();

        assert.equal(result.status, "metadata-ready");
        assert.deepEqual(result.manifest, manifest(kind));
        assert.deepEqual(result.documents, REQUIRED_DOCUMENTS[kind]);
        assert.deepEqual(result.diagnostics, []);
    }
});

test("An extension ID is independent of its organizational directory", async t => {
    const f = fixture(t);

    f.writeManifest(manifest("tools", "inspect-image-2"));

    const first = await f.validate();
    const renamed = path.join(f.root, "different-directory");

    fs.renameSync(f.directory, renamed);

    const second = await f.validate();

    assert.equal(first.manifest.id, "inspect-image-2");
    assert.equal(second.manifest.id, first.manifest.id);
    assert.equal(second.relativePath, "different-directory");
    assert.notEqual(first.directory, second.directory);
});

test("Malformed JSON and non-object manifests are rejected", async t => {
    const f = fixture(t);

    fs.writeFileSync(f.manifestPath, "{broken");
    assertInvalid(await f.validate(), "INVALID_JSON");

    for (const value of [null, [], "example", 42]) {
        f.writeManifest(value);
        assertInvalid(await f.validate(), "INVALID_MANIFEST");
    }
});

test("Unknown, missing and unsupported manifest fields are rejected", async t => {
    const f = fixture(t);

    f.writeManifest({ ...manifest(), unexpected: true });
    assertInvalid(await f.validate(), "UNKNOWN_FIELD");

    for (const field of ["version", "kind", "id", "definition"]) {
        const value = manifest();
        delete value[field];

        f.writeManifest(value);
        assertInvalid(await f.validate(), "MISSING_FIELD");
    }

    for (const version of [0, 2, "1"]) {
        f.writeManifest({ ...manifest(), version });
        assertInvalid(await f.validate(), "UNSUPPORTED_VERSION");
    }
});

test("Manifest kind must match its configured discovery root", async t => {
    const f = fixture(t);

    for (const kind of ["skills", "reminders", "unknown", "tool"]) {
        f.writeManifest(manifest(kind));
        assertInvalid(await f.validate(), "KIND_MISMATCH");
    }
});

test("Extension IDs have a bounded portable lowercase format", async t => {
    const f = fixture(t);

    for (const id of [
        "", "Uppercase", "1first", "a--b", "a-", "-a", "a_b",
        "a.b", "a/b", "a\\b", "../a", "a b", "a\nb", "ä",
        "a".repeat(MAX_ID_LENGTH + 1), null, 123
    ]) {
        f.writeManifest(manifest("tools", id));
        assertInvalid(await f.validate(), "INVALID_ID");
    }

    for (const id of ["a", "a1", "inspect-image-2", "a".repeat(MAX_ID_LENGTH)]) {
        f.writeManifest(manifest("tools", id));
        assert.equal((await f.validate()).manifest.id, id);
    }
});

test("Type-specific definitions are preserved as deeply immutable JSON data", async t => {
    const f = fixture(t);

    const definition = {
        runtime: "node",
        args: [{ name: "path", required: true }],
        nested: { values: [null, false, 42, "text"] }
    };

    f.writeManifest(manifest("tools", "example", definition));

    const result = await f.validate();

    assert.equal(result.status, "metadata-ready");
    assert.deepEqual(result.manifest.definition, definition);

    for (const value of [
        result, result.manifest, result.manifest.definition, result.manifest.definition.args,
        result.manifest.definition.args[0], result.manifest.definition.nested,
        result.manifest.definition.nested.values, result.documents, result.diagnostics
    ]) {
        assert.equal(Object.isFrozen(value), true);
    }

    const original = manifest("tools", "example", definition);
    const normalized = validateManifest(original, "tools");

    original.definition.args[0].name = "changed";
    assert.equal(normalized.definition.args[0].name, "path");
});

test("Definition must be an object and cannot contain unsafe object keys", async t => {
    const f = fixture(t);

    for (const definition of [null, [], "script", false, 42]) {
        f.writeManifest(manifest("tools", "example", definition));
        assertInvalid(await f.validate(), "INVALID_DEFINITION");
    }

    for (const key of ["__proto__", "constructor", "prototype"]) {
        const definition = JSON.parse(`{"nested":{"${key}":{"polluted":true}}}`);

        f.writeManifest(manifest("tools", "example", definition));
        assertInvalid(await f.validate(), "INVALID_DEFINITION");
    }

    assert.equal({}.polluted, undefined);
});

test("Non-finite decoded numeric values are rejected", async t => {
    const f = fixture(t);

    fs.writeFileSync(f.manifestPath,
        '{"version":1,"kind":"tools","id":"example","definition":{"value":1e400}}');

    assertInvalid(await f.validate(), "INVALID_DEFINITION");
});

test("Definition depth and value-count limits reject excessive metadata", async t => {
    const f = fixture(t);

    let nested = {};

    for (let i = 0; i <= MAX_DEFINITION_DEPTH; i++) {
        nested = { child: nested };
    }

    f.writeManifest(manifest("tools", "example", nested));
    assertInvalid(await f.validate(), "DEFINITION_LIMIT");

    f.writeManifest(manifest("tools", "example", {
        values: Array(MAX_DEFINITION_NODES).fill(0)
    }));

    assertInvalid(await f.validate(), "DEFINITION_LIMIT");
});

test("Manifest reading rejects oversized and empty files", async t => {
    const f = fixture(t);

    fs.writeFileSync(f.manifestPath, " ".repeat(MAX_MANIFEST_BYTES + 1));
    assertInvalid(await f.validate(), "MANIFEST_TOO_LARGE");

    fs.writeFileSync(f.manifestPath, "");
    assertInvalid(await f.validate(), "EMPTY_FILE");
});

test("Manifest reading rejects invalid UTF-8", async t => {
    const f = fixture(t);

    fs.writeFileSync(f.manifestPath, Buffer.from([0xc3, 0x28]));

    assertInvalid(await f.validate(), "INVALID_ENCODING");
});

test("Each extension kind requires its designated document files", async t => {
    for (const kind of Object.keys(REQUIRED_DOCUMENTS)) {
        const f = fixture(t, kind);

        for (const filename of REQUIRED_DOCUMENTS[kind]) {
            const location = path.join(f.directory, filename);

            fs.unlinkSync(location);
            assertInvalid(await f.validate(), "MISSING_FILE", filename);

            fs.writeFileSync(location, "");
            assertInvalid(await f.validate(), "EMPTY_FILE", filename);

            fs.writeFileSync(location, "Restored document.");
        }

        assert.equal((await f.validate()).status, "metadata-ready");
    }
});

test("Document directories and junctions are not accepted as regular files", async t => {
    const f = fixture(t);
    const help = path.join(f.directory, "help.md");

    fs.unlinkSync(help);
    fs.mkdirSync(help);

    assertInvalid(await f.validate(), "INVALID_FILE_TYPE", "help.md");

    fs.rmdirSync(help);

    const target = path.join(f.temporary, "external");
    fs.mkdirSync(target);

    fs.symlinkSync(target, help, process.platform === "win32" ? "junction" : "dir");

    assertInvalid(await f.validate(), "INVALID_FILE_TYPE", "help.md");
});

test("Common metadata validation does not execute implementation files", async t => {
    const f = fixture(t);
    const sentinel = path.join(f.temporary, "executed.txt");

    fs.writeFileSync(path.join(f.directory, "implementation.js"),
        `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "executed");`);

    f.writeManifest(manifest("tools", "example", {
        entryPoint: "implementation.js",
        runtime: "node"
    }));

    const result = await f.validate();

    assert.equal(result.status, "metadata-ready");
    assert.equal(fs.existsSync(sentinel), false);
    assert.equal(Object.hasOwn(result, "executable"), false);
    assert.equal(Object.hasOwn(result, "trusted"), false);
});

test("Skill validation does not decode or load full LOD document contents", async t => {
    const f = fixture(t, "skills");

    // A nonempty but invalid UTF-8 document passes the presence-only check.
    // Actual skill retrieval must perform its own bounded UTF-8 validation.
    fs.writeFileSync(path.join(f.directory, "LOD0.md"), Buffer.from([0xff, 0xfe, 0xff]));

    const result = await f.validate();

    assert.equal(result.status, "metadata-ready");
    assert.deepEqual(result.documents, ["LOD2.md", "LOD1.md", "LOD0.md"]);
});

test("A malformed marker remains a discovery boundary during validation", async t => {
    const f = fixture(t);

    fs.unlinkSync(f.manifestPath);
    fs.mkdirSync(f.manifestPath);

    const nested = path.join(f.directory, "nested");

    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, "extension.json"), JSON.stringify(manifest("tools", "nested")));

    const candidate = await f.discover();

    assert.equal(candidate.regularManifest, false);
    assertInvalid(await validateExtensionCandidate(candidate), "INVALID_MANIFEST_ENTRY");
});

test("A manifest removed after discovery is not treated as valid", async t => {
    const f = fixture(t);
    const candidate = await f.discover();

    fs.unlinkSync(f.manifestPath);

    assertInvalid(await validateExtensionCandidate(candidate), "MISSING_FILE");
});

test("A discovered extension directory replaced by a junction is rejected", async t => {
    const f = fixture(t);
    const candidate = await f.discover();
    const moved = path.join(f.temporary, "moved");

    fs.renameSync(f.directory, moved);
    fs.symlinkSync(moved, f.directory, process.platform === "win32" ? "junction" : "dir");

    assertInvalid(await validateExtensionCandidate(candidate), "DIRECTORY_CHANGED");
});

test("A repaired extension is observed on the next validation without changing old results", async t => {
    const f = fixture(t);

    fs.writeFileSync(f.manifestPath, "{broken");

    const initial = await f.validate();

    assertInvalid(initial, "INVALID_JSON");

    f.writeManifest(manifest("tools", "repaired"));

    const repaired = await f.validate();

    assert.equal(repaired.status, "metadata-ready");
    assert.equal(repaired.manifest.id, "repaired");
    assert.equal(initial.status, "invalid");
});

test("Invalid caller inputs cannot be treated as discovered candidates", async t => {
    const f = fixture(t);
    const candidate = await f.discover();

    for (const value of [
        null, [],
        { ...candidate, kind: "unknown" },
        { ...candidate, directory: "relative" },
        { ...candidate, manifestPath: path.join(f.temporary, "external.json") },
        { ...candidate, regularManifest: "yes" }
    ]) {
        await assert.rejects(validateExtensionCandidate(value), /Expected an extension candidate/);
    }
});