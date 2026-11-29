const { LITERAL_ESCAPE, RESERVED_PREFIXES } = require("./compression-format");

const COMPACT_MARKER = "\u2026";

function isHighSurrogate(code) {
    return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(code) {
    return code >= 0xDC00 && code <= 0xDFFF;
}

function createLineLimiter({
    onGroup,
    maxLineLength = null,
    truncateDirection = "end"
} = {}) {
    if (typeof onGroup !== "function") {
        throw new Error("A line limiter group callback is required.");
    }

    if (maxLineLength !== null &&
        (!Number.isSafeInteger(maxLineLength) || maxLineLength < 1)) {
        throw new Error("maxLineLength must be a positive safe integer or null.");
    }

    if (!["start", "end"].includes(truncateDirection)) {
        throw new Error("Invalid truncation direction.");
    }

    const stats = {
        truncatedLines: 0,
        omittedChars: 0,
        compactLines: 0
    };

    let pending = null;

    function begin(record) {
        const prefixSuffix = record.prefixSuffix === true;
        const literalEscape = record.literalEscape === true;

        const escapeFits = literalEscape && maxLineLength > LITERAL_ESCAPE.length;
        const decoration = prefixSuffix ? "|" : escapeFits ? LITERAL_ESCAPE : "";

        return {
            prefixSuffix,
            literalEscape,
            escapeFits,
            outputLanguage: record.outputLanguage,
            decoration,
            capacity: maxLineLength - decoration.length,
            total: 0,
            buffer: ""
        };
    }

    function append(line, text) {
        line.total += text.length;

        // Retain one additional code unit so truncation can detect
        // whether the selected boundary would split a surrogate pair.
        const retain = line.capacity + 1;

        if (truncateDirection === "end") {
            const available = retain - line.buffer.length;

            if (available > 0) {
                line.buffer += text.slice(0, available);
            }
        } else if (text.length >= retain) {
            line.buffer = text.slice(-retain);
        } else {
            const remaining = retain - text.length;

            line.buffer = line.buffer.slice(-remaining) + text;
        }
    }

    function marker(omitted) {
        return `[TRUNCATED: ${omitted} chars omitted from ${truncateDirection}]`;
    }

    function fullMarkerFits(total, keep, capacity) {
        return keep + marker(total - keep).length + Number(keep > 0) <= capacity;
    }

    function maximumRetained(total, capacity) {
        // The marker length depends on the omitted count. Find the
        // largest retained length whose complete representation fits.
        let low = 0;
        let high = Math.min(total - 1, capacity);

        while (low < high) {
            const middle = low + Math.ceil((high - low) / 2);

            if (fullMarkerFits(total, middle, capacity)) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }

        return low;
    }

    function safeRetainedLength(line, keep) {
        if (!keep) return 0;

        const boundary = truncateDirection === "end"
            ? keep
            : line.buffer.length - keep;

        if (boundary > 0 && boundary < line.buffer.length &&
            isHighSurrogate(line.buffer.charCodeAt(boundary - 1)) &&
            isLowSurrogate(line.buffer.charCodeAt(boundary))) {
            return keep - 1;
        }

        return keep;
    }

    function retainedText(line, keep) {
        if (!keep) return "";

        return truncateDirection === "end"
            ? line.buffer.slice(0, keep)
            : line.buffer.slice(-keep);
    }

    function finishLine(line, ending) {
        let text;
        let truncationSpan = null;

        // If an escape cannot fit, a compact truncation must replace
        // enough original content to avoid emitting an ambiguous marker.
        const forceCompact = line.literalEscape && !line.escapeFits;

        if (line.total <= line.capacity && !forceCompact) {
            text = line.buffer;
        } else {
            const fullMarker = !forceCompact &&
                fullMarkerFits(line.total, 0, line.capacity);

            let keep = fullMarker
                ? maximumRetained(line.total, line.capacity)
                : Math.max(0, Math.min(line.total - 1, line.capacity - COMPACT_MARKER.length));

            keep = safeRetainedLength(line, keep);

            if (forceCompact && truncateDirection === "end") {
                while (keep > 0 && RESERVED_PREFIXES.some(prefix =>
                    (retainedText(line, keep) + COMPACT_MARKER).startsWith(prefix))) {
                    keep = safeRetainedLength(line, keep - 1);
                }
            }

            const omitted = line.total - keep;
            const retained = retainedText(line, keep);

            let annotation;

            if (fullMarker) {
                annotation = marker(omitted);

                // The separator itself is part of the configured limit.
                const separator = keep ? " " : "";

                text = truncateDirection === "end"
                    ? retained + separator + annotation
                    : annotation + separator + retained;
            } else {
                stats.compactLines++;

                // A compressed suffix with maxLineLength=1 has
                // space only for its required pipe. The section
                // summary must report the truncation in this case.
                annotation = line.capacity >= COMPACT_MARKER.length
                    ? COMPACT_MARKER
                    : "";

                text = truncateDirection === "end"
                    ? retained + annotation
                    : annotation + retained;
            }

            if (annotation.length) {
                const start = line.decoration.length + (
                    truncateDirection === "end" ? text.length - annotation.length : 0
                );

                truncationSpan = { start, end: start + annotation.length };
            }

            stats.truncatedLines++;
            stats.omittedChars += omitted;
        }

        return {
            kind: "content",
            text: line.decoration + text,
            ending,
            continued: false,
            final: true,
            ...(line.prefixSuffix ? { prefixSuffix: true } : {}),
            ...(line.escapeFits ? { literalEscape: true } : {}),
            ...(truncationSpan ? { truncationSpan } : {}),
            ...(line.outputLanguage ? { outputLanguage: line.outputLanguage } : {})
        };
    }

    function processRecord(record) {
        if (record.kind === "structural") {
            if (pending) {
                throw new Error("Structural output interrupted an unfinished line.");
            }

            return record;
        }

        if (!pending) {
            if (record.continued) {
                throw new Error("Unexpected continuation fragment.");
            }

            pending = begin(record);
        } else if (!record.continued) {
            throw new Error("Expected a continuation fragment.");
        }

        let text = record.text;

        if (record.prefixSuffix && !record.continued) {
            if (!text.startsWith("|")) {
                throw new Error("Compressed suffix is missing its pipe.");
            }

            text = text.slice(1);
        }

        if (record.literalEscape && !record.continued) {
            if (!text.startsWith(LITERAL_ESCAPE)) {
                throw new Error("Literal escape record is missing its escape prefix.");
            }

            text = text.slice(LITERAL_ESCAPE.length);
        }

        append(pending, text);

        if (!record.final) return null;

        const result = finishLine(pending, record.ending);

        pending = null;

        return result;
    }

    function writeGroup(records) {
        if (maxLineLength === null) {
            onGroup(records);
            return;
        }

        // Compression groups contain complete records. Only
        // standalone, uncompressed lines can span multiple groups.
        if (records.length > 1 && (pending ||
            records.some(record => record.continued || !record.final))) {
            throw new Error("Compression groups must contain complete lines.");
        }

        const limited = [];

        for (const record of records) {
            const result = processRecord(record);

            if (result) limited.push(result);
        }

        // Preserve group atomicity, including compression headers
        // and all their associated suffix lines.
        if (limited.length) onGroup(limited);
    }

    function flush() {
        if (pending) {
            throw new Error("Line splitter must finish pending fragments before flushing the limiter.");
        }
    }

    function getStats() {
        return { ...stats };
    }

    function getBufferedChars() {
        return pending?.buffer.length ?? 0;
    }

    return { writeGroup, flush, getStats, getBufferedChars };
}

module.exports = { createLineLimiter, COMPACT_MARKER };