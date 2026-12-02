const { sha256, normalizeLineEndings, splitTextLines, validateExpectedHash } = require("../tools/text-utils");

function assertDocumentText(source) {
    if (typeof source !== "string") {
        throw new TypeError("Agent input must be text.");
    }

    if (Buffer.from(source, "utf8").toString("utf8") !== source) {
        throw new Error("Agent input contains invalid Unicode characters.");
    }
}

function createSnapshot(source, checkpoint = () => {}) {
    assertDocumentText(source);
    checkpoint();

    const normalized = normalizeLineEndings(source);
    const crlfOffsets = [];
    let removed = 0;
    let index = 0;

    for (const match of source.matchAll(/\r\n/g)) {
        if ((index++ & 255) === 0) checkpoint();

        crlfOffsets.push(match.index - removed);
        removed++;
    }

    const endings = source.match(/\r\n|\r|\n/g) ?? [];
    const bytes = Buffer.from(source, "utf8");

    const snapshot = {
        source,
        normalized,
        hash: sha256(bytes),
        byteLength: bytes.length,
        lines: Object.freeze(splitTextLines(source)),
        eol: endings[0] ?? "\n",
        mixedEndings: new Set(endings).size > 1,
        hasFinalNewline: /(?:\r\n|\r|\n)$/.test(source),
        crlfOffsets: Object.freeze(crlfOffsets)
    };

    checkpoint();

    return Object.freeze(snapshot);
}

function verifyDocumentHash(snapshot, expectedHash) {
    validateExpectedHash(expectedHash);

    if (expectedHash === undefined) return;

    if (snapshot.hash !== expectedHash.toLowerCase()) {
        throw new Error(`Agent input hash mismatch: expected ${expectedHash}, found ${snapshot.hash}. Document was not modified.`);
    }
}

function sourceOffsetAt(snapshot, offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > snapshot.normalized.length) {
        throw new RangeError("Normalized document offset is out of bounds.");
    }

    const offsets = snapshot.crlfOffsets;
    let low = 0;
    let high = offsets.length;

    // Each CRLF before the requested offset contributes one additional
    // UTF-16 code unit in the canonical source.
    while (low < high) {
        const middle = Math.floor((low + high) / 2);

        if (offsets[middle] < offset) low = middle + 1;
        else high = middle;
    }

    return offset + low;
}

function applySourceEdits(snapshot, edits, checkpoint = () => {}) {
    if (!Array.isArray(edits)) {
        throw new TypeError("Document edits must be an array.");
    }

    const sourceParts = [];
    const normalizedParts = [];
    let previousEnd = 0;
    let previousStart = -1;

    for (let i = 0; i < edits.length; i++) {
        if ((i & 255) === 0) checkpoint();

        const edit = edits[i];

        if (!edit || typeof edit !== "object") {
            throw new TypeError("Invalid document edit.");
        }

        const { start, end, text } = edit;

        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < previousEnd || end < start || end > snapshot.normalized.length) {
            throw new RangeError("Document edits overlap, are out of order or exceed document bounds.");
        }

        if (start === previousStart) {
            throw new Error("Ambiguous document edits at the same position.");
        }

        assertDocumentText(text);

        const rawStart = sourceOffsetAt(snapshot, start);
        const rawEnd = sourceOffsetAt(snapshot, end);
        const rawPreviousEnd = sourceOffsetAt(snapshot, previousEnd);

        sourceParts.push(snapshot.source.slice(rawPreviousEnd, rawStart), text);
        normalizedParts.push(snapshot.normalized.slice(previousEnd, start), normalizeLineEndings(text));

        previousStart = start;
        previousEnd = end;

        if (rawEnd < rawStart) {
            throw new Error("Invalid canonical document range.");
        }
    }

    sourceParts.push(snapshot.source.slice(sourceOffsetAt(snapshot, previousEnd)));
    normalizedParts.push(snapshot.normalized.slice(previousEnd));

    checkpoint();

    const updated = sourceParts.join("");
    const expected = normalizedParts.join("");

    // A standalone CR adjacent to a standalone LF can otherwise merge
    // into a single CRLF and silently remove a logical line boundary.
    if (normalizeLineEndings(updated) !== expected) {
        throw new Error("Document edit would merge unrelated line endings. Use a more explicit replacement range.");
    }

    assertDocumentText(updated);
    checkpoint();

    return updated;
}

function describeDocumentSnapshot(snapshot) {
    const lineEndings = snapshot.mixedEndings
        ? "mixed"
        : !/[\r\n]/.test(snapshot.source)
            ? "none"
            : { "\n": "LF", "\r\n": "CRLF", "\r": "CR" }[snapshot.eol];

    return [
        'Target: agent-input',
        `SHA-256: ${snapshot.hash}`,
        `UTF-8 bytes: ${snapshot.byteLength}`,
        `Total lines: ${snapshot.lines.length}`,
        `Line endings: ${lineEndings}`,
        `Final newline: ${snapshot.hasFinalNewline ? "yes" : "no"}`
    ].join("\r\n") + "\r\n";
}

module.exports = {
    createSnapshot, verifyDocumentHash, sourceOffsetAt,
    applySourceEdits, describeDocumentSnapshot
};