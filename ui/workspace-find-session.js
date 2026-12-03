(() => {
    const node = typeof module !== "undefined" && module.exports;

    const engine = node ? require("./workspace-find") : window.WorkspaceFind;
    const sourceEngine = node ? require("./workspace-find-source") : window.WorkspaceFindSource;
    const { normalizeEditorText } = node ? require("./editor-source") : window.EditorSource;

    function create() {
        let target = null;
        let result = null;
        let query = "";
        let caseSensitive = false;
        let index = -1;

        function getState() {
            const search = result?.ok
                ? target.kind === "output" ? result : result.search
                : null;

            return Object.freeze({
                targetId: target?.id ?? null,
                kind: target?.kind ?? null,
                query,
                caseSensitive,
                result,
                search,
                index,
                count: search?.matches.length ?? 0,
                complete: search?.complete ?? true,
                match: search?.matches[index] ?? null,
                error: result?.ok === false ? result.error : null
            });
        }

        function reset() {
            target = null;
            result = null;
            query = "";
            caseSensitive = false;
            index = -1;
        }

        function sameSource(previous, next) {
            if (!previous || previous.id !== next.id || previous.kind !== next.kind) {
                return false;
            }

            if (next.kind === "output") {
                return previous.source === next.source;
            }

            return previous.scope === next.scope &&
                ["prefix", "raw", "suffix"].every(
                    key => previous.parts[key] === next.parts[key]
                );
        }

        function captureTarget(next) {
            if (!next || typeof next.id !== "string" ||
                !["input", "output", "output-prefix", "output-suffix"].includes(next.kind)) {
                throw new TypeError("Invalid workspace search target.");
            }

            if (next.kind === "output") {
                if (typeof next.source !== "string") {
                    throw new TypeError("Output search requires displayed text.");
                }

                return Object.freeze({
                    id: next.id, kind: next.kind, source: next.source
                });
            }

            if (!next.parts || ["prefix", "raw", "suffix"].some(
                key => typeof next.parts[key] !== "string"
            )) {
                throw new TypeError("Input search requires canonical source regions.");
            }

            return Object.freeze({
                id: next.id,
                kind: next.kind,
                scope: next.scope ?? "document",
                parts: Object.freeze({
                    prefix: next.parts.prefix,
                    raw: next.parts.raw,
                    suffix: next.parts.suffix
                })
            });
        }

        function update(nextTarget, nextQuery, nextCaseSensitive = false) {
            const next = captureTarget(nextTarget);

            if (typeof nextQuery !== "string" ||
                typeof nextCaseSensitive !== "boolean") {
                throw new TypeError("Invalid workspace search options.");
            }

            const normalizedQuery = normalizeEditorText(nextQuery);

            const sameOptions = query === normalizedQuery &&
                caseSensitive === nextCaseSensitive;

            if (sameOptions && sameSource(target, next) && result) {
                return getState();
            }

            const previous = getState();

            const caseOnly = query === normalizedQuery &&
                caseSensitive !== nextCaseSensitive &&
                sameSource(target, next);

            const preserveMatch = (sameOptions || caseOnly) &&
                target?.id === next.id &&
                target?.kind === next.kind &&
                target?.scope === next.scope;

            target = next;
            query = normalizedQuery;
            caseSensitive = nextCaseSensitive;

            result = target.kind === "output"
                ? engine.findMatches(target.source, query, { caseSensitive })
                : sourceEngine.searchInput(target.parts, query, {
                    caseSensitive, scope: target.scope
                });

            const search = result.ok
                ? target.kind === "output" ? result : result.search
                : null;

            index = search?.matches.length ? 0 : -1;

            if (index >= 0 && preserveMatch && previous.match) {
                const exact = search.matches.findIndex(match =>
                    match.start === previous.match.start &&
                    match.end === previous.match.end
                );

                if (exact !== -1) {
                    index = exact;
                } else if (caseOnly) {
                    // Preserve document position rather than the old
                    // ordinal index, which may have changed.
                    for (let candidate = search.matches.length - 1; candidate >= 0; candidate--) {
                        if (search.matches[candidate].start < previous.match.start) {
                            index = candidate;
                            break;
                        }
                    }
                }
            }

            return getState();
        }

        function move(direction) {
            if (direction !== 1 && direction !== -1) {
                throw new RangeError("Search navigation requires direction 1 or -1.");
            }

            const { count } = getState();

            if (count) index = (index + direction + count) % count;

            return getState();
        }

        function selectAtOrAfter(offset) {
            if (!Number.isSafeInteger(offset) || offset < 0) {
                throw new RangeError("Invalid search navigation offset.");
            }

            const { search, count } = getState();

            if (!count) return getState();

            const next = search.matches.findIndex(match => match.start >= offset);

            index = next === -1 ? 0 : next;

            return getState();
        }

        function selectExactRange(start, end) {
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
                start < 0 || end <= start) {
                throw new RangeError("Invalid exact search range.");
            }

            const { search, count } = getState();

            if (!count) return getState();

            const exact = search.matches.findIndex(match =>
                match.start === start && match.end === end
            );

            if (exact !== -1) index = exact;

            return getState();
        }

        return Object.freeze({
            update, move, reset, getState, selectAtOrAfter, selectExactRange
        });
    }

    const api = Object.freeze({ create });

    if (node) module.exports = api;
    else window.WorkspaceFindSession = api;
})();