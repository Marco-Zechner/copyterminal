(() => {
    function normalizeEditorText(source) {
        if (typeof source !== "string") {
            throw new TypeError("Editor source must be text.");
        }

        return source.replace(/\r\n|\r/g, "\n");
    }

    // Convert an offset in the normalized textarea representation
    // into an offset in the original, potentially mixed-ending source.
    function sourceOffsetAt(source, offset) {
        if (!Number.isSafeInteger(offset) || offset < 0) {
            throw new RangeError("Invalid editor offset.");
        }

        let rawOffset = 0;
        let viewOffset = 0;

        while (viewOffset < offset && rawOffset < source.length) {
            if (source[rawOffset] === "\r" && source[rawOffset + 1] === "\n") {
                rawOffset += 2;
            } else {
                rawOffset++;
            }

            viewOffset++;
        }

        if (viewOffset !== offset) {
            throw new RangeError("Editor offset exceeds source length.");
        }

        return rawOffset;
    }

    function isMatchingRange(previous, next, start, end) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start || end > previous.length) {
            return false;
        }

        const suffixLength = previous.length - end;

        if (next.length < start + suffixLength) return false;

        return next.startsWith(previous.slice(0, start)) &&
            next.endsWith(previous.slice(end));
    }

    function findChangedRange(previous, next, preferred = {}) {
        // Native beforeinput selection information disambiguates edits
        // involving repeated text where a textual comparison cannot.
        if (isMatchingRange(previous, next, preferred.start, preferred.end)) {
            return {
                start: preferred.start,
                end: preferred.end,
                nextEnd: next.length - (previous.length - preferred.end)
            };
        }

        let start = 0;
        const sharedLength = Math.min(previous.length, next.length);

        while (start < sharedLength && previous[start] === next[start]) {
            start++;
        }

        let end = previous.length;
        let nextEnd = next.length;

        while (end > start && nextEnd > start &&
            previous[end - 1] === next[nextEnd - 1]) {
            end--;
            nextEnd--;
        }

        return { start, end, nextEnd };
    }

    function joinSourceParts(parts) {
        let result = "";

        for (const part of parts) {
            if (!part.length) continue;

            // Deleting text between a standalone CR and a standalone LF
            // must not accidentally merge two logical line endings.
            if (result.endsWith("\r") && part.startsWith("\n")) {
                result += "\n";
            }

            result += part;
        }

        return result;
    }

    function reconcileSource(source, nextValue, options = {}) {
        const previous = normalizeEditorText(source);
        const next = normalizeEditorText(nextValue);

        // An unchanged display must never normalize the stored source.
        if (previous === next) return source;

        const { start, end, nextEnd } = findChangedRange(previous, next, options);
        const rawStart = sourceOffsetAt(source, start);
        const rawEnd = sourceOffsetAt(source, end);

        const replacement = next.slice(start, nextEnd);

        let inserted;

        if (typeof options.insertedText === "string" &&
            normalizeEditorText(options.insertedText) === replacement) {
            // Clipboard text may carry its own exact newline representation.
            inserted = options.insertedText;
        } else {
            // Newly typed line breaks follow the first existing line ending,
            // or LF when the document has no established convention.
            const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";

            inserted = replacement.replace(/\n/g, eol);
        }

        const result = joinSourceParts([
            source.slice(0, rawStart),
            inserted,
            source.slice(rawEnd)
        ]);

        if (normalizeEditorText(result) !== next) {
            throw new Error("Editor source reconciliation produced inconsistent text.");
        }

        return result;
    }

    const api = {
        normalizeEditorText,
        sourceOffsetAt,
        findChangedRange,
        reconcileSource
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.EditorSource = api;
    }
})();