const {
    MIN_BLANK_LINES,
    MAX_BLANK_GROUP_LINES,
    encodeBlankRun
} = require("./compression-format");

function isEmptyLine(record) {
    return record.kind === "content" &&
        record.text === "" &&
        !record.continued &&
        record.final &&
        ["\n", "\r\n", "\r"].includes(record.ending);
}

// This stage runs before common-prefix compression. It receives
// logical line records or oversized fragments and emits records.
function createBlankCompressor({ onRecord } = {}) {
    if (typeof onRecord !== "function") {
        throw new Error("A blank compressor record callback is required.");
    }

    let endings = [];

    function flush() {
        if (!endings.length) return;

        const pending = endings;
        endings = [];

        if (pending.length >= MIN_BLANK_LINES) {
            onRecord(encodeBlankRun(pending));
            return;
        }

        for (const ending of pending) {
            onRecord({
                kind: "content",
                text: "",
                ending,
                continued: false,
                final: true
            });
        }
    }

    function write(record) {
        if (isEmptyLine(record)) {
            endings.push(record.ending);

            // Bound storage even for arbitrarily long runs with
            // alternating line-ending styles.
            if (endings.length === MAX_BLANK_GROUP_LINES) {
                flush();
            }

            return;
        }

        flush();
        onRecord(record);
    }

    function getBufferedLines() {
        return endings.length;
    }

    return { write, flush, getBufferedLines };
}

module.exports = { createBlankCompressor };