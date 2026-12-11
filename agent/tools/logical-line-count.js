// Count logical lines without constructing an array of line contents.
// Keep separator and final-newline semantics consistent with splitTextLines.
function countLogicalLines(text) {
    if (typeof text !== "string") {
        throw new TypeError("Logical line counting requires text.");
    }

    if (!text.length) return 0;

    let count = 0;

    for (let index = 0; index < text.length; index++) {
        const character = text.charCodeAt(index);

        if (character === 13) {
            count++;

            // Treat CRLF as a single logical separator.
            if (text.charCodeAt(index + 1) === 10) index++;
        } else if (character === 10) {
            count++;
        }
    }

    const last = text.charCodeAt(text.length - 1);

    // An unterminated final line still counts.
    if (last !== 13 && last !== 10) count++;

    return count;
}

module.exports = { countLogicalLines };