(() => {
    const { REGION_KEYS } = typeof module !== "undefined" && module.exports
        ? require("./highlight-projection")
        : window.HighlightProjection;

    const { normalizeEditorText } = typeof module !== "undefined" && module.exports
        ? require("./editor-source")
        : window.EditorSource;

    function projectDiagnostics(document, diagnostics) {
        const result = Object.fromEntries(REGION_KEYS.map(key => [
            key, { text: document.regions[key].text, diagnostics: [] }
        ]));

        const regions = REGION_KEYS.map(key => ({
            key, ...document.regions[key]
        }));

        const nonempty = regions.filter(region => region.sourceEnd > region.sourceStart);

        function append(region, diagnostic, start, end) {
            const localOffset = offset => normalizeEditorText(document.source.slice(
                region.sourceStart, offset
            )).length;

            result[region.key].diagnostics.push({
                ...diagnostic,
                start: localOffset(start),
                end: localOffset(end)
            });
        }

        function appendPoint(diagnostic) {
            const position = diagnostic.start;

            // Prefer a region beginning at the diagnostic position.
            // At a virtual separator or EOF, use the preceding editor.
            const region = nonempty.find(item =>
                position >= item.sourceStart && position < item.sourceEnd)
                ?? [...nonempty].reverse().find(item => position >= item.sourceEnd)
                ?? nonempty[0]
                ?? regions.find(item => item.key === "raw");

            const offset = Math.max(region.sourceStart, Math.min(region.sourceEnd, position));

            append(region, diagnostic, offset, offset);
        }

        for (const diagnostic of diagnostics) {
            if (!Number.isSafeInteger(diagnostic.start)
                || !Number.isSafeInteger(diagnostic.end)
                || diagnostic.start < 0
                || diagnostic.end < diagnostic.start
                || diagnostic.end > document.source.length) {
                continue;
            }

            if (diagnostic.start === diagnostic.end) {
                appendPoint(diagnostic);
                continue;
            }

            let projected = false;

            for (const region of nonempty) {
                const start = Math.max(diagnostic.start, region.sourceStart);
                const end = Math.min(diagnostic.end, region.sourceEnd);

                if (start >= end) continue;

                append(region, diagnostic, start, end);
                projected = true;
            }

            // Diagnostics entirely inside synthetic separators still
            // receive a visible insertion marker.
            if (!projected) appendPoint(diagnostic);
        }

        return result;
    }

    // Build non-overlapping display runs without duplicating text.
    // Errors take precedence over overlapping warning underlines.
    function getDecorationRuns(text, diagnostics) {
        const events = new Map();

        function eventAt(offset) {
            if (!events.has(offset)) {
                events.set(offset, { error: 0, warning: 0, points: [] });
            }

            return events.get(offset);
        }

        for (const item of diagnostics) {
            if (!["error", "warning"].includes(item.severity)
                || !Number.isInteger(item.start)
                || !Number.isInteger(item.end)
                || item.start < 0 || item.end < item.start
                || item.end > text.length) {
                continue;
            }

            if (item.start === item.end
                || !text.slice(item.start, item.end).replace(/\n/g, "").length) {
                eventAt(item.start).points.push(item);
                continue;
            }

            eventAt(item.start)[item.severity]++;
            eventAt(item.end)[item.severity]--;
        }

        const runs = [];
        const counts = { error: 0, warning: 0 };
        let cursor = 0;

        function severity() {
            return counts.error > 0 ? "error" : counts.warning > 0 ? "warning" : null;
        }

        function appendText(end) {
            if (end > cursor) {
                runs.push({ text: text.slice(cursor, end), severity: severity() });
            }

            cursor = end;
        }

        for (const offset of [...events.keys()].sort((a, b) => a - b)) {
            appendText(offset);

            const event = events.get(offset);

            counts.error += event.error;
            counts.warning += event.warning;

            if (event.points.length) {
                runs.push({
                    text: "",
                    point: true,
                    severity: event.points.some(item => item.severity === "error")
                        ? "error" : "warning"
                });
            }
        }

        appendText(text.length);

        return runs;
    }

    function getDiagnosticRows(text, diagnostics) {
        const starts = [0];

        for (let index = 0; index < text.length; index++) {
            if (text[index] === "\n") starts.push(index + 1);
        }

        function rowAt(offset) {
            let low = 0, high = starts.length;

            while (low + 1 < high) {
                const middle = Math.floor((low + high) / 2);

                if (starts[middle] <= offset) low = middle;
                else high = middle;
            }

            return low;
        }

        const rows = new Map();

        for (const item of diagnostics) {
            if (!Number.isInteger(item.start) || item.start < 0 || item.start > text.length) continue;

            const row = rowAt(item.start);

            if (!rows.has(row)) rows.set(row, { row, diagnostics: [] });

            rows.get(row).diagnostics.push(item);
        }

        return [...rows.values()]
            .sort((a, b) => a.row - b.row)
            .map(entry => ({
                ...entry,
                severity: entry.diagnostics.some(item => item.severity === "error")
                    ? "error" : "warning"
            }));
    }

    function projectModuleDiagnostics(ranges, diagnostics) {
        const result = new Map();

        if (!Array.isArray(ranges)) return result;

        function append(range, diagnostic) {
            if (!range) return;

            if (!result.has(range.index)) result.set(range.index, []);

            result.get(range.index).push(diagnostic);
        }

        function pointRange(position) {
            // Prefer a containing module, then the preceding module.
            // Missing characters at the end of an invocation should
            // remain associated with that invocation.
            return ranges.find(range => position >= range.start && position < range.end)
                ?? [...ranges].reverse().find(range => range.end <= position)
                ?? ranges[0];
        }

        for (const diagnostic of diagnostics) {
            if (!Number.isSafeInteger(diagnostic.start)
                || !Number.isSafeInteger(diagnostic.end)
                || diagnostic.start < 0 || diagnostic.end < diagnostic.start) {
                continue;
            }

            if (diagnostic.start === diagnostic.end) {
                append(pointRange(diagnostic.start), diagnostic);
                continue;
            }

            const matching = ranges.filter(range =>
                range.start < diagnostic.end && range.end > diagnostic.start);

            if (!matching.length) {
                append(pointRange(diagnostic.start), diagnostic);
                continue;
            }

            for (const range of matching) append(range, diagnostic);
        }

        return result;
    }

    const api = Object.freeze({
        projectDiagnostics, getDecorationRuns, getDiagnosticRows,
        projectModuleDiagnostics
    });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.DiagnosticProjection = api;
})();