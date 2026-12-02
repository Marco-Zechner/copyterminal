const { normalizeLineEndings } = require("../tools/text-utils");

function documentRecords(snapshot, checkpoint = () => {}) {
    const records = [];

    for (const match of snapshot.source.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
        if (!match[0].length) continue;
        if ((records.length & 255) === 0) checkpoint();

        records.push({ text: match[1], ending: match[2] });
    }

    checkpoint();

    return records;
}

function insertedRecords(lines, ending) {
    return lines.map(text => ({ text, ending }));
}

function reconstructDocument(snapshot, records, checkpoint = () => {}) {
    const parts = [];
    const expected = [];

    for (let i = 0; i < records.length; i++) {
        if ((i & 255) === 0) checkpoint();

        const record = records[i];

        if (typeof record.text !== "string" || /[\r\n]/.test(record.text)) {
            throw new Error("Invalid logical document line.");
        }

        const needsEnding = i < records.length - 1 || snapshot.hasFinalNewline;
        const ending = needsEnding ? record.ending || snapshot.eol : "";

        parts.push(record.text, ending);
        expected.push(record.text, needsEnding ? "\n" : "");
    }

    if (!snapshot.hasFinalNewline && records.length && records.at(-1).text === "") {
        throw new Error("Line edit would introduce a final newline into a document without one.");
    }

    checkpoint();

    const source = parts.join("");

    if (normalizeLineEndings(source) !== expected.join("")) {
        throw new Error("Document edit would merge unrelated line endings. Use a more explicit replacement range.");
    }

    checkpoint();

    return source;
}

function replaceLineRange(snapshot, start, end, newLines, checkpoint = () => {}) {
    const original = documentRecords(snapshot, checkpoint);

    return reconstructDocument(snapshot, [
        ...original.slice(0, start),
        ...insertedRecords(newLines, snapshot.eol),
        ...original.slice(end)
    ], checkpoint);
}

function reconstructPatch(snapshot, hunks, checkpoint = () => {}) {
    const original = documentRecords(snapshot, checkpoint);
    const records = [];
    let cursor = 0;

    function copyUntil(end) {
        while (cursor < end) {
            if ((cursor & 255) === 0) checkpoint();
            records.push(original[cursor++]);
        }
    }

    // The caller must validate all hunks with applyUnifiedDiff before
    // reconstruction. Context records retain their original terminators.
    for (const hunk of hunks) {
        checkpoint();
        copyUntil(hunk.oldRange.offset);

        for (let i = 0; i < hunk.records.length; i++) {
            if ((i & 255) === 0) checkpoint();

            const record = hunk.records[i];

            if (record.operation === " ") {
                records.push(original[cursor++]);
            } else if (record.operation === "-") {
                cursor++;
            } else if (record.operation === "+") {
                records.push({ text: record.text, ending: snapshot.eol });
            }
        }
    }

    copyUntil(original.length);

    return reconstructDocument(snapshot, records, checkpoint);
}

module.exports = {
    documentRecords, reconstructDocument, replaceLineRange, reconstructPatch
};