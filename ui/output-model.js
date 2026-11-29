(() => {
    const commonJS = typeof module !== "undefined" && module.exports;

    const OutputHighlight = commonJS ? require("./output-highlight") : window.OutputHighlight;
    const SyntaxHighlight = commonJS ? require("./syntax-highlight") : window.SyntaxHighlight;
    const EditorSource = commonJS ? require("./editor-source") : window.EditorSource;

    const MAX_CHARS = SyntaxHighlight.LIMITS.maxChars;
    const MAX_SPANS = OutputHighlight.MAX_SPANS;

    function frameSpans(text, metadata = {}) {
        if (!text.length) return [];

        if (["structural", "error", "warning", "success"].includes(metadata.kind)) {
            return [{ start: 0, end: text.length, kind: metadata.kind }];
        }

        if (metadata.outputLanguage) {
            return [{
                start: 0, end: text.length, kind: "code",
                language: metadata.outputLanguage
            }];
        }

        return [];
    }

    function getFrameSpans(text, processedText, metadata = {}) {
        const raw = frameSpans(text, metadata);

        const processed = !processedText.length ? []
            : Object.hasOwn(metadata, "processedSpans") ? metadata.processedSpans
            : frameSpans(processedText, metadata);

        return { raw, processed };
    }

    function appendSpans(existing, offset, text, additions) {
        // Once the decoration budget is exceeded, retain the text but
        // disable highlighting for this representation of the run.
        if (existing === null) return null;

        if (!Number.isSafeInteger(offset) || offset < 0
            || offset + text.length > MAX_CHARS
            || !Array.isArray(existing)
            || !OutputHighlight.validateSpans(text, additions)) {
            return null;
        }

        for (const addition of additions) {
            const start = offset + addition.start;
            const end = offset + addition.end;
            const previous = existing.at(-1);

            if (previous && start < previous.end) return null;

            if (previous?.end === start
                && previous.kind === addition.kind
                && previous.language === addition.language) {
                previous.end = end;
                continue;
            }

            if (existing.length >= MAX_SPANS) return null;

            existing.push({
                start, end, kind: addition.kind,
                ...(addition.kind === "code" ? { language: addition.language } : {})
            });
        }

        return existing;
    }

    // The target owns rawOutput, processedOutput and their corresponding
    // span arrays. This function updates only the metadata arrays.
    // Call it before appending the actual text.
    function appendMetadata(target, text, processedText, metadata = {}) {
        const spans = getFrameSpans(text, processedText, metadata);

        target.rawOutputSpans = appendSpans(
            target.rawOutputSpans, target.rawOutput.length, text, spans.raw
        );

        target.processedOutputSpans = appendSpans(
            target.processedOutputSpans, target.processedOutput.length,
            processedText, spans.processed
        );
    }

    function resetMetadata(target, metadata = {}) {
        target.rawOutputSpans = appendSpans(
            [], 0, target.rawOutput, frameSpans(target.rawOutput, metadata)
        );

        target.processedOutputSpans = appendSpans(
            [], 0, target.processedOutput, frameSpans(target.processedOutput, metadata)
        );
    }

    function restoreSpans(text, spans) {
        if (spans === null || text.length > MAX_CHARS) return null;

        if (spans === undefined) return [];

        if (!OutputHighlight.validateSpans(text, spans)) return null;

        return spans.map(span => ({
            start: span.start, end: span.end, kind: span.kind,
            ...(span.kind === "code" ? { language: span.language } : {})
        }));
    }

    function restoreMetadata(target, entry) {
        target.rawOutputSpans = restoreSpans(
            target.rawOutput, entry.rawOutputSpans
        );

        target.processedOutputSpans = restoreSpans(
            target.processedOutput, entry.processedOutputSpans
        );
    }

    function normalizeProjection(source, spans) {
        if (!SyntaxHighlight.withinLimits(source)
            || !OutputHighlight.validateSpans(source, spans)) {
            return null;
        }

        const text = EditorSource.normalizeEditorText(source);

        let position = 0;
        let removed = 0;

        // Mapping requests arrive in sorted order. Walk the source
        // once instead of normalizing a growing substring for each span.
        function offsetAt(offset) {
            while (position < offset) {
                if (source[position] === "\n" && source[position - 1] === "\r") {
                    removed++;
                }

                position++;
            }

            return offset - removed;
        }

        const projected = [];

        for (const span of spans) {
            const start = offsetAt(span.start);
            const end = offsetAt(span.end);

            // A span containing only the LF half of a CRLF has no
            // independently visible character in a native textarea.
            if (start === end) continue;

            projected.push({ ...span, start, end });
        }

        if (!OutputHighlight.validateSpans(text, projected)) return null;

        return { text, spans: projected };
    }

    function projectOutput(source, spans, prism) {
        const projection = normalizeProjection(source, spans);

        if (!projection) return null;

        try {
            const tokens = OutputHighlight.tokenizeOutput(
                projection.text, projection.spans, prism
            );

            return tokens === null ? null : { text: projection.text, tokens };
        } catch {
            return null;
        }
    }

    // Coordinates in these mappings refer to normalized source text.
    // The original physical line endings remain in the output model.
    function mapSourceOffset(offset, hiddenRanges) {
        let removed = 0;

        for (const range of hiddenRanges) {
            if (offset < range.start) break;

            if (offset <= range.end) {
                return range.start - removed;
            }

            removed += range.end - range.start;
        }

        return offset - removed;
    }

    function mapDisplayOffset(offset, hiddenRanges, rightAffinity = false) {
        let removed = 0;

        for (const range of hiddenRanges) {
            const position = range.start - removed;

            if (offset < position) break;

            if (offset === position && !rightAffinity) {
                return range.start;
            }

            removed += range.end - range.start;
        }

        return offset + removed;
    }

    function projectDisplayOutput(source, spans, prism) {
        const projection = projectOutput(source, spans, prism);

        if (!projection) return null;

        const tokens = [];
        const parts = [];
        const hiddenRanges = [];

        let position = 0;

        const flatten = commonJS
            ? require("./highlight-projection").flattenTokens
            : window.HighlightProjection.flattenTokens;

        for (const item of projection.tokens) {
            const value = typeof item === "string" ? item : flatten(item);

            // Hide only complete SGR styling sequences recognized by
            // the ANSI tokenizer. Other controls and malformed sequences
            // remain visible as inert text.
            const hidden = typeof item !== "string"
                && item.type === "ansi-control"
                && /^(?:\x1b\[|\u009b)[0-9;:]*m$/.test(value);

            if (hidden) {
                const previous = hiddenRanges.at(-1);

                if (previous?.end === position) {
                    previous.end += value.length;
                } else {
                    hiddenRanges.push({
                        start: position,
                        end: position + value.length
                    });
                }
            } else {
                tokens.push(item);
                parts.push(value);
            }

            position += value.length;
        }

        if (position !== projection.text.length) return null;

        const text = parts.join("");

        if (flatten(tokens) !== text) return null;

        return { text, tokens, hiddenRanges };
    }

    const api = Object.freeze({
        getFrameSpans, appendSpans, appendMetadata,
        resetMetadata, restoreMetadata, restoreSpans,
        normalizeProjection, projectOutput, projectDisplayOutput,
        mapSourceOffset, mapDisplayOffset,
        MAX_CHARS, MAX_SPANS
    });

    if (commonJS) module.exports = api;
    else window.OutputModel = api;
})();