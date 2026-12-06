const { TextDecoder } = require("node:util");

const MAX_REVIEW_LINE_BYTES = 1024 * 1024;
const MAX_REVIEW_LINE_TOTAL_BYTES = 16 * 1024 * 1024;

function describeTextLines(bytes) {
    if (!Buffer.isBuffer(bytes)) {
        throw new Error("Text line classification requires file bytes.");
    }

    if (bytes.length > MAX_REVIEW_LINE_BYTES) {
        return { lineCount: null, lineCountStatus: "file-limit" };
    }

    let text;

    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return { lineCount: null, lineCountStatus: "not-text" };
    }

    // Conservative text heuristic. Valid UTF-8 alone does not establish
    // that arbitrary bytes represent an ordinary text document.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(text)) {
        return { lineCount: null, lineCountStatus: "not-text" };
    }

    if (!text.length) {
        return { lineCount: 0, lineCountStatus: "text" };
    }

    let lineCount = 0;

    // CRLF is one physical separator. A final separator terminates
    // the last line without introducing an additional empty line.
    for (const _match of text.matchAll(/\r\n|\r|\n/g)) {
        lineCount++;
    }

    if (!/[\r\n]$/.test(text)) lineCount++;

    return { lineCount, lineCountStatus: "text" };
}

module.exports = {
    MAX_REVIEW_LINE_BYTES,
    MAX_REVIEW_LINE_TOTAL_BYTES,
    describeTextLines
};