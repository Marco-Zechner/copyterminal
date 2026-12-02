(() => {
    const { normalizeEditorText, reconcileSource } =
        typeof module !== "undefined" && module.exports
            ? require("./editor-source")
            : window.EditorSource;

    const HISTORY_LIMITS = Object.freeze({
        maxEntries: 100,
        maxChars: 2000000
    });

    function snapshot(source) {
        return {
            source,
            view: normalizeEditorText(source)
        };
    }

    function preferredRange(previous, next, edit) {
        const { start, end, inputType } = edit;

        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start || end > previous.length) {
            return {};
        }

        const removed = previous.length - next.length;

        // Collapsed selections are common for native Backspace/Delete,
        // including deletion of words and multi-code-unit characters.
        if (start === end && removed > 0) {
            if (/^delete.*Backward$/.test(inputType ?? "")) {
                return { start: Math.max(0, start - removed), end };
            }

            if (/^delete.*Forward$/.test(inputType ?? "")) {
                return { start, end: Math.min(previous.length, end + removed) };
            }
        }

        return { start, end };
    }

    function createState(initialSource = "") {
        let history = [snapshot(initialSource)];
        let index = 0;
        let revision = 0;
        const captures = new WeakSet();

        function current() {
            return history[index];
        }

        function reset(source) {
            history = [snapshot(source)];
            index = 0;
            revision++;
        }

        function remember(source) {
            history.splice(index + 1);
            history.push(snapshot(source));
            index = history.length - 1;
            revision++;

            let chars = history.reduce((total, entry) =>
                total + entry.source.length + entry.view.length, 0);

            while (history.length > 1 &&
                (history.length > HISTORY_LIMITS.maxEntries ||
                    chars > HISTORY_LIMITS.maxChars)) {
                const removed = history.shift();

                chars -= removed.source.length + removed.view.length;
                index--;
            }
        }

        function accept(nextValue, edit = {}) {
            const next = normalizeEditorText(nextValue);
            const previous = current();

            if (next === previous.view) return previous.source;

            const undo = edit.inputType === "historyUndo";
            const redo = edit.inputType === "historyRedo";

            if (undo || redo) {
                const direction = undo ? -1 : 1;

                // Native undo can combine multiple input events.
                // Restore the closest matching retained source snapshot.
                for (let i = index + direction;
                    i >= 0 && i < history.length;
                    i += direction) {
                    if (history[i].view === next) {
                        index = i;
                        revision++;
                        return current().source;
                    }
                }
            }

            const source = reconcileSource(previous.source, next, {
                ...preferredRange(previous.view, next, edit),
                insertedText: edit.insertedText
            });

            // If native history no longer corresponds to retained snapshots,
            // reconcile the visible edit and begin a new source history.
            if (undo || redo) reset(source);
            else remember(source);

            return source;
        }

        function setValue(source) {
            if (source !== current().source) reset(source);

            return current().view;
        }

        function capture() {
            const captured = Object.freeze({
                source: current().source,
                revision
            });

            captures.add(captured);

            return captured;
        }

        function matchesCapture(captured) {
            return captures.has(captured) &&
                captured.revision === revision &&
                captured.source === current().source;
        }

        function applyExact(source, captured) {
            if (typeof source !== "string") {
                throw new TypeError("Editor source must be text.");
            }

            if (!matchesCapture(captured)) {
                return {
                    ok: false,
                    changed: false,
                    error: "Editor document changed since the captured revision."
                };
            }

            const changed = source !== current().source;

            if (changed) {
                const previous = current();
                const next = snapshot(source);
                const requiredChars = previous.source.length + previous.view.length +
                    next.source.length + next.view.length;

                if (requiredChars > HISTORY_LIMITS.maxChars) {
                    return {
                        ok: false,
                        changed: false,
                        error: "Correction exceeds the editor undo retention budget. Document was not modified."
                    };
                }

                remember(source);
            }

            return {
                ok: true,
                changed,
                source: current().source,
                view: current().view,
                revision
            };
        }

        function moveHistory(direction) {
            const next = index + direction;

            if (next < 0 || next >= history.length) {
                return { changed: false, ...capture(), view: current().view };
            }

            index = next;
            revision++;

            return { changed: true, ...capture(), view: current().view };
        }

        return {
            getValue: () => current().source,
            getView: () => current().view,
            getRevision: () => revision,
            getHistorySize: () => history.length,
            canUndo: () => index > 0,
            canRedo: () => index < history.length - 1,
            capture,
            matchesCapture,
            applyExact,
            undo: () => moveHistory(-1),
            redo: () => moveHistory(1),
            setValue,
            accept
        };
    }

    const api = { HISTORY_LIMITS, preferredRange, createState };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.EditorState = api;
    }
})();