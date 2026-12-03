(() => {
    const node = typeof module !== "undefined" && module.exports;

    const { normalizeEditorText } = node
        ? require("./editor-source") : window.EditorSource;

    const { projectSources } = node
        ? require("./highlight-projection") : window.HighlightProjection;

    const engine = node
        ? require("./workspace-find") : window.WorkspaceFind;

    const REGION_KEYS = Object.freeze(["prefix", "raw", "suffix"]);
    const documents = new WeakMap();

    function failure(error) {
        return { ok: false, error };
    }

    // Count the initial entries satisfying a monotonic predicate.
    function countBefore(values, predicate) {
        let low = 0;
        let high = values.length;

        while (low < high) {
            const middle = low + Math.floor((high - low) / 2);

            if (predicate(values[middle], middle)) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        return low;
    }

    function createOffsetMap(source) {
        if (typeof source !== "string") {
            throw new TypeError("Offset mapping requires text.");
        }

        // Every CRLF removes one UTF-16 code unit from the editor view.
        // Store only the physical LF positions, not one entry per character.
        const collapsed = [];

        let offset = source.indexOf("\r\n");

        while (offset !== -1) {
            collapsed.push(offset + 1);
            offset = source.indexOf("\r\n", offset + 2);
        }

        const sourceLength = source.length;
        const viewLength = sourceLength - collapsed.length;

        function sourceOffsetAt(viewOffset) {
            if (!Number.isSafeInteger(viewOffset) || viewOffset < 0 ||
                viewOffset > viewLength) {
                throw new RangeError("Invalid normalized editor offset.");
            }

            return viewOffset + countBefore(collapsed,
                (position, index) => position - index <= viewOffset);
        }

        function viewOffsetAt(sourceOffset) {
            if (!Number.isSafeInteger(sourceOffset) || sourceOffset < 0 ||
                sourceOffset > sourceLength) {
                throw new RangeError("Invalid canonical source offset.");
            }

            // The boundary between CR and LF maps to the end of the
            // displayed newline. Normalized ranges never split CRLF.
            return sourceOffset - countBefore(collapsed,
                position => position < sourceOffset);
        }

        return Object.freeze({
            sourceLength, viewLength, sourceOffsetAt, viewOffsetAt
        });
    }

    function searchInput(parts, query, options = {}) {
        if (!parts || REGION_KEYS.some(key => typeof parts[key] !== "string")) {
            return failure("Missing canonical input regions.");
        }

        if (typeof query !== "string") {
            return failure("Search query must be text.");
        }

        if (!options || typeof options !== "object") {
            return failure("Invalid search options.");
        }

        const length = REGION_KEYS.reduce((total, key) =>
            total + parts[key].length, 0);

        if (length > engine.LIMITS.maxSourceLength) {
            return failure("Input exceeds the document search limit.");
        }

        const exactParts = Object.freeze(Object.fromEntries(
            REGION_KEYS.map(key => [key, parts[key]])
        ));

        const projection = projectSources(exactParts);
        const source = projection.source;

        if (source.length > engine.LIMITS.maxSourceLength) {
            return failure("Combined input exceeds the document search limit.");
        }

        const scope = options.scope ?? "document";

        if (scope !== "document" && !REGION_KEYS.includes(scope)) {
            return failure("Invalid input search scope.");
        }

        const combinedMap = createOffsetMap(source);
        const normalizedSource = normalizeEditorText(source);

        let viewStart = 0;
        let viewEnd = normalizedSource.length;

        if (scope !== "document") {
            const region = projection.regions[scope];

            viewStart = combinedMap.viewOffsetAt(region.sourceStart);
            viewEnd = combinedMap.viewOffsetAt(region.sourceEnd);

            // A CRLF can physically span two independent editors.
            // Neither individual scope owns that complete logical newline.
            if (combinedMap.sourceOffsetAt(viewEnd) > region.sourceEnd) {
                viewEnd--;
            }

            viewEnd = Math.max(viewStart, viewEnd);
        }

        const search = engine.findMatches(
            normalizedSource.slice(viewStart, viewEnd),
            normalizeEditorText(query),
            options
        );

        if (!search.ok) return search;

        const snapshot = Object.freeze({
            ok: true,
            parts: exactParts,
            source,
            scope,
            search
        });

        documents.set(snapshot, {
            projection,
            combinedMap,
            normalizedSource,
            viewStart,
            viewEnd,
            regionMaps: Object.fromEntries(REGION_KEYS.map(key =>
                [key, createOffsetMap(exactParts[key])]
            ))
        });

        return snapshot;
    }

    function mapRange(snapshot, start, end) {
        const document = documents.get(snapshot);

        if (!document) {
            return failure("Invalid workspace search snapshot.");
        }

        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end <= start || end > snapshot.search.source.length) {
            return failure("Invalid workspace match range.");
        }

        const sourceStart = document.combinedMap.sourceOffsetAt(document.viewStart + start);
        const sourceEnd = document.combinedMap.sourceOffsetAt(document.viewStart + end);

        const regions = [];

        for (const key of REGION_KEYS) {
            const region = document.projection.regions[key];
            const intersectionStart = Math.max(sourceStart, region.sourceStart);
            const intersectionEnd = Math.min(sourceEnd, region.sourceEnd);

            if (intersectionStart >= intersectionEnd) continue;

            const localStart = intersectionStart - region.sourceStart;
            const localEnd = intersectionEnd - region.sourceStart;
            const map = document.regionMaps[key];

            regions.push(Object.freeze({
                region: key,
                sourceStart: localStart,
                sourceEnd: localEnd,
                start: map.viewOffsetAt(localStart),
                end: map.viewOffsetAt(localEnd)
            }));
        }

        const coveredLength = regions.reduce((total, region) =>
            total + region.sourceEnd - region.sourceStart, 0);

        return Object.freeze({
            ok: true,
            sourceStart,
            sourceEnd,
            regions: Object.freeze(regions),
            includesVirtualSeparator: coveredLength !== sourceEnd - sourceStart,
            singleRegion: regions.length === 1 &&
                coveredLength === sourceEnd - sourceStart
        });
    }

    function mapMatch(snapshot, index) {
        if (!documents.has(snapshot) || !Number.isInteger(index) ||
            index < 0 || index >= snapshot.search.matches.length) {
            return failure("The selected workspace match is unavailable.");
        }

        const match = snapshot.search.matches[index];

        return mapRange(snapshot, match.start, match.end);
    }

    function planInputReplacement(snapshot, replacement, index = null) {
        const document = documents.get(snapshot);

        if (!document) {
            return failure("Invalid workspace search snapshot.");
        }

        if (typeof replacement !== "string") {
            return failure("Replacement must be text.");
        }

        const normalized = normalizeEditorText(replacement);
        const plan = engine.planReplacement(snapshot.search, normalized, index);

        if (!plan.ok) return plan;

        if (!plan.changed) {
            return Object.freeze({
                ok: true,
                changed: false,
                matchedCount: plan.matchedCount,
                changedCount: 0,
                originalSource: snapshot.source,
                proposedSource: snapshot.source,
                parts: snapshot.parts,
                region: null
            });
        }

        const edits = [];
        let target = null;

        for (const edit of plan.edits) {
            const mapped = mapRange(snapshot, edit.start, edit.end);

            if (!mapped.ok) return mapped;

            if (!mapped.singleRegion) {
                return failure("Replacement crosses input regions or an implicit separator. Edit the affected text within one input region.");
            }

            const region = mapped.regions[0];

            if (target !== null && target !== region.region) {
                return failure("Replacement affects multiple independent input regions. Replace occurrences separately.");
            }

            target = region.region;

            edits.push({
                start: region.sourceStart,
                end: region.sourceEnd
            });
        }

        const originalRegionSource = snapshot.parts[target];

        // Newly inserted line endings follow the existing editor
        // convention. Unmatched physical source is never normalized.
        const eol = originalRegionSource.match(/\r\n|\r|\n/)?.[0] ?? "\n";
        const inserted = normalized.replace(/\n/g, eol);

        let proposedLength = originalRegionSource.length;

        for (const edit of edits) {
            proposedLength += inserted.length - (edit.end - edit.start);
        }

        if (proposedLength > engine.LIMITS.maxSourceLength) {
            return failure("Replacement exceeds the canonical document size limit.");
        }

        const chunks = [];
        let offset = 0;

        for (const edit of edits) {
            chunks.push(originalRegionSource.slice(offset, edit.start), inserted);
            offset = edit.end;
        }

        chunks.push(originalRegionSource.slice(offset));

        const proposedRegionSource = chunks.join("");

        const parts = Object.freeze({
            ...snapshot.parts,
            [target]: proposedRegionSource
        });

        const region = document.projection.regions[target];

        const expectedSource =
            snapshot.source.slice(0, region.sourceStart) +
            proposedRegionSource +
            snapshot.source.slice(region.sourceEnd);

        const actualSource = projectSources(parts).source;

        const expectedView =
            document.normalizedSource.slice(0, document.viewStart) +
            plan.proposedSource +
            document.normalizedSource.slice(document.viewEnd);

        if (actualSource !== expectedSource ||
            normalizeEditorText(actualSource) !== expectedView) {
            return failure("Replacement would change an input boundary or merge physical line endings. Document was not modified.");
        }

        if (actualSource.length > engine.LIMITS.maxSourceLength) {
            return failure("Replacement exceeds the combined document size limit.");
        }

        return Object.freeze({
            ok: true,
            changed: true,
            matchedCount: plan.matchedCount,
            changedCount: plan.changedCount,
            originalSource: snapshot.source,
            proposedSource: actualSource,
            originalRegionSource,
            proposedRegionSource,
            parts,
            region: target
        });
    }

    const api = Object.freeze({
        createOffsetMap, searchInput, mapRange, mapMatch, planInputReplacement
    });

    if (node) module.exports = api;
    else window.WorkspaceFindSource = api;
})();