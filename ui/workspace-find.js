(() => {
    const LIMITS = Object.freeze({
        maxSourceLength: 5_000_000,
        maxQueryLength: 4096,
        maxMatches: 50_000
    });

    const snapshots = new WeakSet();

    function failure(error) {
        return { ok: false, error };
    }

    function escapeLiteral(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function findMatches(source, query, { caseSensitive = false } = {}) {
        if (typeof source !== "string" || typeof query !== "string") {
            return failure("Search source and query must be text.");
        }

        if (typeof caseSensitive !== "boolean") {
            return failure("Invalid case-sensitive matching option.");
        }

        if (query.length > LIMITS.maxQueryLength) {
            return failure(`Search text exceeds ${LIMITS.maxQueryLength} characters.`);
        }

        if (query && source.length > LIMITS.maxSourceLength) {
            return failure(`Document exceeds the ${LIMITS.maxSourceLength} character search limit.`);
        }

        const matches = [];
        let complete = true;

        if (query) {
            // Escaped literal patterns avoid interpreting user input as regex.
            // Unicode-aware matching preserves offsets in the original string
            // without constructing a potentially length-changing lowercase copy.
            const pattern = new RegExp(escapeLiteral(query), caseSensitive ? "gu" : "giu");

            let match;

            while ((match = pattern.exec(source)) !== null) {
                if (matches.length === LIMITS.maxMatches) {
                    complete = false;
                    break;
                }

                matches.push(Object.freeze({
                    start: match.index,
                    end: match.index + match[0].length
                }));
            }
        }

        const result = Object.freeze({
            ok: true,
            source,
            query,
            caseSensitive,
            matches: Object.freeze(matches),
            complete
        });

        snapshots.add(result);

        return result;
    }

    function planReplacement(snapshot, replacement, index = null) {
        if (!snapshots.has(snapshot)) {
            return failure("Invalid search snapshot. Search the document again.");
        }

        if (typeof replacement !== "string") {
            return failure("Replacement must be text.");
        }

        if (!snapshot.matches.length) {
            return failure("No matching occurrences.");
        }

        if (index === null && !snapshot.complete) {
            return failure("Replace all is unavailable because the search exceeded the match limit.");
        }

        if (index !== null && (!Number.isInteger(index) || index < 0 ||
            index >= snapshot.matches.length)) {
            return failure("The selected match is no longer available.");
        }

        if (replacement.length > LIMITS.maxSourceLength) {
            return failure("Replacement text exceeds the document size limit.");
        }

        const source = snapshot.source;
        const selected = index === null ? snapshot.matches : [snapshot.matches[index]];
        const edits = [];

        let proposedLength = source.length;

        for (const { start, end } of selected) {
            if (source.slice(start, end) === replacement) continue;

            proposedLength += replacement.length - (end - start);
            edits.push(Object.freeze({ start, end, replacement }));
        }

        if (proposedLength > LIMITS.maxSourceLength) {
            return failure("Replacement would exceed the document size limit.");
        }

        const chunks = [];
        let offset = 0;

        for (const edit of edits) {
            chunks.push(source.slice(offset, edit.start), edit.replacement);
            offset = edit.end;
        }

        chunks.push(source.slice(offset));

        return Object.freeze({
            ok: true,
            changed: edits.length > 0,
            matchedCount: selected.length,
            changedCount: edits.length,
            originalSource: source,
            proposedSource: chunks.join(""),
            edits: Object.freeze(edits)
        });
    }

    const api = Object.freeze({ LIMITS, findMatches, planReplacement });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.WorkspaceFind = api;
    }
})();