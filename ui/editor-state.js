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

        function current() {
            return history[index];
        }

        function reset(source) {
            history = [snapshot(source)];
            index = 0;
        }

        function remember(source) {
            history.splice(index + 1);
            history.push(snapshot(source));
            index = history.length - 1;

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

        return {
            getValue: () => current().source,
            getView: () => current().view,
            getHistorySize: () => history.length,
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