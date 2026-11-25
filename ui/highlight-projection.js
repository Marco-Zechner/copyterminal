(() => {
    const { normalizeEditorText, findChangedRange } =
        typeof module !== "undefined" && module.exports
            ? require("./editor-source")
            : window.EditorSource;

    const REGION_KEYS = Object.freeze(["prefix", "raw", "suffix"]);

    function projectSources(parts) {
        let source = "";
        const regions = {};

        for (const key of REGION_KEYS) {
            const value = parts[key];

            if (typeof value !== "string") {
                throw new TypeError(`Missing source region: ${key}`);
            }

            // Nonempty editor regions are separated by a logical newline.
            // Existing line endings take precedence over virtual separators.
            // Empty regions contribute neither text nor separators.
            const separator = source.length && value.length &&
                !/[\r\n]$/.test(source) && !/^[\r\n]/.test(value)
                ? "\n" : "";

            source += separator;

            const sourceStart = source.length;
            let viewStart = normalizeEditorText(source).length;

            // A CRLF can span two editors. Both native textareas display
            // their own newline, but the combined document contains one.
            if (source.endsWith("\r") && value.startsWith("\n")) {
                viewStart--;
            }

            source += value;

            regions[key] = {
                sourceStart,
                sourceEnd: source.length,
                separatorBefore: separator,
                viewStart,
                viewEnd: normalizeEditorText(source).length,
                text: normalizeEditorText(value)
            };
        }

        return { source, text: normalizeEditorText(source), regions };
    }

    function sliceTokens(tokens, start, end) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start) {
            throw new RangeError("Invalid highlight range.");
        }

        let position = 0;

        function visit(value) {
            if (Array.isArray(value)) {
                const result = [];

                for (const child of value) {
                    const sliced = visit(child);

                    if (sliced !== null) result.push(sliced);
                }

                return result.length ? result : null;
            }

            if (typeof value === "string") {
                const from = Math.max(0, start - position);
                const to = Math.min(value.length, end - position);

                position += value.length;

                return from < to ? value.slice(from, to) : null;
            }

            if (!value || typeof value.type !== "string") {
                throw new Error("Invalid highlight token.");
            }

            const content = visit(value.content);

            if (content === null) return null;

            return { type: value.type, alias: value.alias, content };
        }

        const result = visit(tokens);

        if (end > position) {
            throw new RangeError("Highlight range exceeds tokenized source.");
        }

        if (result === null) return [];

        return Array.isArray(result) ? result : [result];
    }

    function flattenTokens(tokens) {
        if (typeof tokens === "string") return tokens;
        if (Array.isArray(tokens)) return tokens.map(flattenTokens).join("");

        return flattenTokens(tokens.content);
    }

    function projectTokens(document, tokens) {
        if (flattenTokens(tokens) !== document.text) {
            throw new Error("Tokenized document does not match source.");
        }

        const result = {};

        for (const key of REGION_KEYS) {
            const region = document.regions[key];
            const sliced = sliceTokens(tokens, region.viewStart, region.viewEnd);

            if (flattenTokens(sliced) !== region.text) {
                throw new Error(`Highlight projection mismatch: ${key}`);
            }

            result[key] = { text: region.text, tokens: sliced };
        }

        return result;
    }

    function reconcileTokens(previousText, previousTokens, nextText) {
        if (flattenTokens(previousTokens) !== previousText) {
            throw new Error("Previous highlight tokens do not match source.");
        }

        if (previousText === nextText) return previousTokens;

        const { start, end, nextEnd } = findChangedRange(previousText, nextText);

        const result = [
            ...sliceTokens(previousTokens, 0, start),
            nextText.slice(start, nextEnd),
            ...sliceTokens(previousTokens, end, previousText.length)
        ];

        if (flattenTokens(result) !== nextText) {
            throw new Error("Provisional highlights do not match current text.");
        }

        return result;
    }

    const api = {
        REGION_KEYS, projectSources, sliceTokens,
        flattenTokens, projectTokens, reconcileTokens
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.HighlightProjection = api;
    }
})();