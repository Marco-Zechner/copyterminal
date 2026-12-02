const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const {
    createSnapshot, verifyDocumentHash, sourceOffsetAt,
    applySourceEdits, describeDocumentSnapshot
} = require("../agent/hotfix/document");

test("Document snapshots preserve exact canonical source", () => {
    const source = "\uFEFFA\r\nB\nC\rD";
    const snapshot = createSnapshot(source);

    assert.equal(snapshot.source, source);
    assert.equal(snapshot.normalized, "\uFEFFA\nB\nC\nD");
    assert.equal(snapshot.mixedEndings, true);
    assert.equal(snapshot.hasFinalNewline, false);
    assert.deepEqual(snapshot.lines, ["\uFEFFA", "B", "C", "D"]);
    assert.equal(snapshot.byteLength, Buffer.byteLength(source, "utf8"));
    assert.equal(snapshot.hash, createHash("sha256").update(source, "utf8").digest("hex"));
});

test("Snapshot hashes distinguish different newline representations", () => {
    const lf = createSnapshot("A\nB");
    const crlf = createSnapshot("A\r\nB");
    const cr = createSnapshot("A\rB");

    assert.equal(lf.normalized, crlf.normalized);
    assert.equal(lf.normalized, cr.normalized);
    assert.equal(new Set([lf.hash, crlf.hash, cr.hash]).size, 3);
});

test("Snapshot hashes preserve leading BOM characters", () => {
    assert.notEqual(createSnapshot("example").hash, createSnapshot("\uFEFFexample").hash);
});

test("Snapshot hash guards reject stale document content", () => {
    const original = createSnapshot("original");
    const changed = createSnapshot("changed");

    assert.doesNotThrow(() => verifyDocumentHash(original, original.hash));
    assert.doesNotThrow(() => verifyDocumentHash(original, original.hash.toUpperCase()));
    assert.doesNotThrow(() => verifyDocumentHash(original, undefined));
    assert.throws(() => verifyDocumentHash(changed, original.hash), /hash mismatch/i);
    assert.throws(() => verifyDocumentHash(original, "invalid"), /64 hexadecimal/);
});

test("Canonical offset mapping handles mixed line endings", () => {
    const snapshot = createSnapshot("A\r\nB\nC\rD");

    assert.deepEqual(
        Array.from({ length: snapshot.normalized.length + 1 }, (_, index) => sourceOffsetAt(snapshot, index)),
        [0, 1, 3, 4, 5, 6, 7, 8]
    );
});

test("Canonical offset mapping handles consecutive CRLF endings", () => {
    const snapshot = createSnapshot("\r\n\r\nX\r\n");

    assert.deepEqual(
        Array.from({ length: snapshot.normalized.length + 1 }, (_, index) => sourceOffsetAt(snapshot, index)),
        [0, 2, 4, 5, 7]
    );
});

test("Canonical offsets support UTF-16 code units", () => {
    const snapshot = createSnapshot("A\u{1F600}\r\nB");

    assert.equal(snapshot.normalized.length, 5);
    assert.equal(sourceOffsetAt(snapshot, 3), 3);
    assert.equal(sourceOffsetAt(snapshot, 4), 5);
    assert.equal(sourceOffsetAt(snapshot, 5), 6);
});

test("Canonical offsets reject invalid coordinates", () => {
    const snapshot = createSnapshot("abc");

    for (const offset of [-1, 0.5, 4, NaN, Infinity, "1"]) {
        assert.throws(() => sourceOffsetAt(snapshot, offset), /offset/);
    }
});

test("Targeted replacements preserve unrelated mixed line endings", () => {
    const snapshot = createSnapshot("A\r\nincorrect\nC\rD");

    const start = snapshot.normalized.indexOf("incorrect");

    const updated = applySourceEdits(snapshot, [
        { start, end: start + "incorrect".length, text: "correct" }
    ]);

    assert.equal(updated, "A\r\ncorrect\nC\rD");
    assert.equal(snapshot.source, "A\r\nincorrect\nC\rD");
});

test("Multiple edits preserve untouched source between matches", () => {
    const snapshot = createSnapshot("old\r\nkeep\nold\rkeep\r\nold");
    const source = snapshot.normalized;

    const matches = [...source.matchAll(/old/g)].map(match => ({
        start: match.index,
        end: match.index + 3,
        text: "new"
    }));

    assert.equal(applySourceEdits(snapshot, matches), "new\r\nkeep\nnew\rkeep\r\nnew");
});

test("Inserted payload line endings are preserved exactly", () => {
    const snapshot = createSnapshot("A\r\nold\nZ");

    const updated = applySourceEdits(snapshot, [
        { start: 2, end: 5, text: "B\rC\r\nD" }
    ]);

    assert.equal(updated, "A\r\nB\rC\r\nD\nZ");
});

test("Replacing normalized newlines replaces complete canonical endings", () => {
    const snapshot = createSnapshot("A\r\nB");

    assert.equal(applySourceEdits(snapshot, [
        { start: 1, end: 2, text: "\n" }
    ]), "A\nB");
});

test("Document operations can insert at the beginning and end", () => {
    const snapshot = createSnapshot("body");

    assert.equal(applySourceEdits(snapshot, [
        { start: 0, end: 0, text: "prefix\n" },
        { start: 4, end: 4, text: "\r\nsuffix" }
    ]), "prefix\nbody\r\nsuffix");
});

test("Document operations support empty documents and complete deletion", () => {
    assert.equal(applySourceEdits(createSnapshot(""), []), "");

    assert.equal(applySourceEdits(createSnapshot(""), [
        { start: 0, end: 0, text: "created in memory" }
    ]), "created in memory");

    const snapshot = createSnapshot("A\r\nB\n");

    assert.equal(applySourceEdits(snapshot, [
        { start: 0, end: snapshot.normalized.length, text: "" }
    ]), "");
});

test("No-op document edits do not normalize the original source", () => {
    const source = "A\r\nB\nC\r";
    const snapshot = createSnapshot(source);

    assert.equal(applySourceEdits(snapshot, []), source);
    assert.equal(applySourceEdits(snapshot, [
        { start: 2, end: 3, text: "B" }
    ]), source);
});

test("Document edit ranges reject overlaps and ambiguous coordinates", () => {
    const snapshot = createSnapshot("abcdef");

    const cases = [
        [{ start: -1, end: 1, text: "" }],
        [{ start: 2, end: 1, text: "" }],
        [{ start: 0, end: 7, text: "" }],
        [{ start: 0, end: 3, text: "" }, { start: 2, end: 4, text: "" }],
        [{ start: 4, end: 5, text: "" }, { start: 1, end: 2, text: "" }],
        [{ start: 2, end: 2, text: "A" }, { start: 2, end: 2, text: "B" }]
    ];

    for (const edits of cases) {
        assert.throws(() => applySourceEdits(snapshot, edits));
    }

    assert.equal(snapshot.source, "abcdef");
});

test("Document operations refuse accidental CR and LF merging", () => {
    const snapshot = createSnapshot("A\rX\nB");

    assert.throws(() => applySourceEdits(snapshot, [
        { start: 2, end: 3, text: "" }
    ]), /merge unrelated line endings/);

    assert.equal(snapshot.source, "A\rX\nB");
});

test("Explicit replacement can safely resolve newline merging", () => {
    const snapshot = createSnapshot("A\rX\nB");

    assert.equal(applySourceEdits(snapshot, [
        { start: 1, end: 4, text: "\r\n\n" }
    ]), "A\r\n\nB");
});

test("Document operations reject invalid Unicode instead of silently changing it", () => {
    assert.throws(() => createSnapshot("\uD800"), /invalid Unicode/);

    assert.throws(() => applySourceEdits(createSnapshot("A"), [
        { start: 0, end: 1, text: "\uD800" }
    ]), /invalid Unicode/);

    const snapshot = createSnapshot("\u{1F600}");

    assert.throws(() => applySourceEdits(snapshot, [
        { start: 0, end: 1, text: "" }
    ]), /invalid Unicode/);
});

test("Document snapshots and their structural arrays are immutable", () => {
    const snapshot = createSnapshot("A\r\nB");

    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.lines), true);
    assert.equal(Object.isFrozen(snapshot.crlfOffsets), true);
});

test("Snapshot creation supports cancellation checkpoints", () => {
    let calls = 0;
    const source = "line\r\n".repeat(2000);

    assert.throws(() => createSnapshot(source, () => {
        if (++calls === 3) throw new Error("cancelled");
    }), /cancelled/);
});

test("Multiple document edits support cancellation checkpoints", () => {
    const source = "x".repeat(2000);
    const snapshot = createSnapshot(source);

    const edits = Array.from({ length: 2000 }, (_, index) => ({
        start: index, end: index + 1, text: "y"
    }));

    let calls = 0;

    assert.throws(() => applySourceEdits(snapshot, edits, () => {
        if (++calls === 3) throw new Error("cancelled");
    }), /cancelled/);

    assert.equal(snapshot.source, source);
});

test("Document metadata identifies virtual input rather than a file", () => {
    const snapshot = createSnapshot("A\r\nB\n");
    const metadata = describeDocumentSnapshot(snapshot);

    assert.match(metadata, /Target: agent-input/);
    assert.ok(metadata.includes(snapshot.hash));
    assert.match(metadata, /UTF-8 bytes: 5/);
    assert.match(metadata, /Total lines: 2/);
    assert.match(metadata, /Line endings: mixed/);
    assert.match(metadata, /Final newline: yes/);
    assert.doesNotMatch(metadata, /File bytes:/);
});

test("Document metadata correctly reports empty and single-line sources", () => {
    for (const source of ["", "single line"]) {
        const metadata = describeDocumentSnapshot(createSnapshot(source));

        assert.match(metadata, /Line endings: none/);
        assert.match(metadata, /Final newline: no/);
    }
});