const DEFAULT_MAX_BUFFERED_CHARS = 64 * 1024;

// A logical line can consist of multiple fragments.
// Only its final fragment carries the original line ending.
// Concatenating every fragment's text and ending reconstructs the input.
function createLineSplitter({ onFragment, maxBufferedChars = DEFAULT_MAX_BUFFERED_CHARS } = {}) {
    if (typeof onFragment !== "function") {
        throw new Error("A line fragment callback is required.");
    }

    if (!Number.isSafeInteger(maxBufferedChars) || maxBufferedChars < 1) {
        throw new Error("maxBufferedChars must be a positive safe integer.");
    }

    let buffer = "";
    let pendingCR = false;
    let continued = false;

    function emitFragment(ending, final) {
        const fragment = {
            text: buffer,
            ending,
            continued,
            final
        };

        buffer = "";
        continued = !final;

        onFragment(fragment);
    }

    function appendRange(text, start, end) {
        while (start < end) {
            if (buffer.length === maxBufferedChars) {
                emitFragment("", false);
            }

            const available = maxBufferedChars - buffer.length;
            const length = Math.min(available, end - start);

            buffer += text.slice(start, start + length);
            start += length;
        }
    }

    function write(text) {
        if (typeof text !== "string") {
            throw new Error("Line splitter input must be text.");
        }

        if (!text.length) return;

        let start = 0;

        // A CR at the end of a previous chunk might belong to CRLF.
        if (pendingCR) {
            pendingCR = false;

            if (text[0] === "\n") {
                emitFragment("\r\n", true);
                start = 1;
            } else {
                emitFragment("\r", true);
            }
        }

        const breaks = /[\r\n]/g;
        breaks.lastIndex = start;

        let match;

        while ((match = breaks.exec(text)) !== null) {
            const position = match.index;

            appendRange(text, start, position);

            if (match[0] === "\r") {
                if (position + 1 === text.length) {
                    pendingCR = true;
                    start = text.length;
                    break;
                }

                if (text[position + 1] === "\n") {
                    emitFragment("\r\n", true);
                    breaks.lastIndex = position + 2;
                } else {
                    emitFragment("\r", true);
                }
            } else {
                emitFragment("\n", true);
            }

            start = breaks.lastIndex;
        }

        appendRange(text, start, text.length);
    }

    // Flush at a tool or structural output boundary.
    // Never synthesize a newline for a partial final line.
    function flush() {
        if (pendingCR) {
            pendingCR = false;
            emitFragment("\r", true);
        } else if (buffer.length || continued) {
            emitFragment("", true);
        }
    }

    function getBufferedChars() {
        return buffer.length + Number(pendingCR);
    }

    return { write, flush, getBufferedChars };
}

module.exports = { createLineSplitter, DEFAULT_MAX_BUFFERED_CHARS };