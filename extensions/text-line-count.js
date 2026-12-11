const { TextDecoder } = require("node:util");
const { countLogicalLines } = require("../agent/tools/logical-line-count");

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

    return { lineCount: countLogicalLines(text), lineCountStatus: "text" };
}

module.exports = {
    MAX_REVIEW_LINE_BYTES,
    MAX_REVIEW_LINE_TOTAL_BYTES,
    describeTextLines
};