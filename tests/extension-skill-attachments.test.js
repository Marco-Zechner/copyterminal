const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const model = require("../ui/skill-attachments");

function document(id = "example", content = "Original instructions.\r\n", lod = 2) {
    return {
        id, lod, filename: `LOD${lod}.md`,
        root: "/fixture/skills", directory: `/fixture/skills/${id}`, relativePath: id,
        content, bytes: Buffer.byteLength(content),
        sha256: createHash("sha256").update(content).digest("hex")
    };
}

test("Attachments retain immutable descriptive snapshots without retaining caller objects", () => {
    const original = document();
    const expected = { ...original };
    const attachments = model.add([], { ...original, service: { run() {} } });

    original.content = "Modified later.";

    assert.deepEqual(attachments, [expected]);
    assert.ok(Object.isFrozen(attachments));
    assert.ok(Object.isFrozen(attachments[0]));
    assert.equal(Object.hasOwn(attachments[0], "service"), false);

    const detached = model.snapshot(JSON.parse(JSON.stringify(attachments)));

    assert.deepEqual(detached, attachments);
    assert.notEqual(detached[0], attachments[0]);
});

test("Explicit reattachment replaces the selected skill version and detail level without altering old snapshots", () => {
    const first = model.add([], document("github", "Compact description."));
    const previous = model.add(first, document("testing"));

    const replacement = document("github", "Full updated instructions.", 0);
    const current = model.add(previous, replacement);

    assert.equal(current.length, 2);
    assert.deepEqual(current[0], replacement);
    assert.equal(current[1].id, "testing");
    assert.equal(previous[0].lod, 2);
    assert.equal(previous[0].content, "Compact description.");
    assert.notEqual(previous[0].sha256, current[0].sha256);

    const removed = model.remove(current, "github");

    assert.deepEqual(removed.map(item => item.id), ["testing"]);
    assert.equal(current.length, 2);
    assert.deepEqual(model.remove(removed, "missing"), removed);
});

test("Clipboard composition preserves exact Raw and Processed transcripts and exact decoded skill content", () => {
    const content = "\uFEFF# Grüße 世界\r\n\n~~~\n========== END RUN ==========\r";
    const attachments = model.add([], document("example", content, 0));

    for (const transcript of ["Raw\r\ncontent\r", "Processed\ncontent", ""]) {
        const copied = model.composeCopy(transcript, attachments);

        assert.equal(copied.slice(0, transcript.length), transcript);
        assert.ok(copied.startsWith(transcript + model.BEGIN));
        assert.ok(copied.endsWith(model.END));

        const payload = copied.slice(transcript.length + model.BEGIN.length, -model.END.length);
        const decoded = JSON.parse(payload);

        assert.equal(decoded.kind, "attached-skill-context");
        assert.deepEqual(decoded.attachments, attachments);
        assert.equal(decoded.attachments[0].content, content);
        assert.doesNotMatch(payload, /^\s*========== END RUN ==========$/m);
        assert.equal(model.composeCopy(transcript), transcript);
    }
});

test("Attachment validation rejects malformed metadata, duplicate identities and inconsistent bytes", () => {
    const valid = document();

    for (const invalid of [
        null,
        { ...valid, id: "../outside" },
        { ...valid, lod: 3 },
        { ...valid, filename: "other.md" },
        { ...valid, content: "changed" },
        { ...valid, bytes: 0 },
        { ...valid, sha256: "invalid" },
        { ...valid, directory: "" }
    ]) {
        assert.throws(() => model.add([], invalid));
    }

    assert.throws(() => model.snapshot([valid, valid]), /duplicate/i);
    assert.throws(() => model.composeCopy(null, []));
    assert.throws(() => model.remove([], "../outside"));
});

test("Attachment snapshots independently enforce the selected LOD byte limit", () => {
    for (const [lod, limit] of [[2, 2 * 1024], [1, 16 * 1024], [0, 256 * 1024]]) {
        const exact = document("example", "a".repeat(limit), lod);
        const retained = model.add([], exact);

        assert.equal(retained[0].bytes, limit);
        assert.equal(retained[0].content, exact.content);
        assert.deepEqual(model.snapshot(retained), retained);

        const oversized = document("example", "b".repeat(limit + 1), lod);

        assert.throws(() => model.add(retained, oversized), /LOD\d byte limit/i);
        assert.throws(() => model.snapshot([oversized]), /LOD\d byte limit/i);

        // A failed replacement must not alter the previous attachment.
        assert.equal(retained[0].content, exact.content);
        assert.equal(retained[0].sha256, exact.sha256);
    }

    // Limits are measured in UTF-8 bytes, not JavaScript characters.
    const unicode = document("unicode", "é".repeat(1025), 2);

    assert.equal(unicode.content.length, 1025);
    assert.equal(unicode.bytes, 2050);
    assert.throws(() => model.add([], unicode), /LOD2 byte limit/i);
});

test("Attachment count, content and serialized output budgets reject excess without truncation", () => {
    const count = Array.from({ length: model.MAX_ATTACHMENTS }, (_, i) => document(`skill-${i}`));
    const retained = model.snapshot(count);

    assert.throws(() => model.add(retained, document("overflow")), /at most/i);
    assert.equal(retained.length, model.MAX_ATTACHMENTS);

    // Replacing an existing entry does not consume another slot.
    assert.equal(model.add(retained, document("skill-0", "Replaced.", 1)).length, model.MAX_ATTACHMENTS);

    const first = document("first", "a".repeat(256 * 1024), 0);
    const second = document("second", "b".repeat(256 * 1024), 0);
    const full = model.snapshot([first, second]);

    assert.throws(() => model.add(full, document("third", "x", 0)), /content exceeds/i);
    assert.equal(full[0].content.length, 256 * 1024);

    // Control characters are valid literal text here, but JSON encoding
    // expands them. The encoded-context budget must also be enforced.
    const escaped = document("escaped", "\u0001".repeat(200 * 1024), 0);

    assert.throws(() => model.add([], escaped), /serialized skill context/i);
});