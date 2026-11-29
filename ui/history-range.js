(() => {
    const decorations = new Map();

    function lineRange(text, start, end) {
        if (typeof text !== "string"
            || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
            || start < 0 || end <= start || end > text.length) {
            return null;
        }

        // Textarea coordinates use normalized LF line endings.
        // A selected trailing newline belongs to the preceding line.
        let first = 0;
        let last = 0;

        for (let index = 0; index < end - 1; index++) {
            if (text[index] !== "\n") continue;

            last++;

            if (index < start) first++;
        }

        return { first, last };
    }

    function clear(editor) {
        const decoration = decorations.get(editor);

        if (!decoration) return;

        decoration.dispose();
        decorations.delete(editor);
    }

    function clearAll() {
        for (const editor of decorations.keys()) clear(editor);
    }

    function reveal(editor, ranges, { scroll = true, select = true, fallback = false } = {}) {
        clear(editor);

        if (!editor || !Array.isArray(ranges) || !ranges.length) return false;

        const text = editor.value;
        const rows = [];

        for (const range of ranges) {
            const row = lineRange(text, range.start, range.end);

            if (!row) return false;

            const previous = rows.at(-1);

            if (previous && row.first <= previous.last + 1) {
                previous.last = Math.max(previous.last, row.last);
            } else {
                rows.push(row);
            }
        }

        const wrapper = window.LineEditor.getContainer(editor);

        if (!wrapper || !editor.clientHeight) return false;

        const layer = document.createElement("div");
        layer.className = "history-range-layer";
        layer.dataset.mapping = fallback ? "fallback" : "exact";
        layer.setAttribute("aria-hidden", "true");

        // One element per contiguous row interval, not per character
        // or line. Large selections remain inexpensive to decorate.
        const bands = rows.map(row => {
            const band = document.createElement("div");

            band.className = "history-range-band";
            layer.append(band);

            return { row, band };
        });

        wrapper.append(layer);

        function paint() {
            if (editor.value !== text) {
                clear(editor);
                return;
            }

            const style = getComputedStyle(editor);
            const lineHeight = parseFloat(style.lineHeight) || 21;
            const padding = parseFloat(style.paddingTop) || 0;

            for (const { row, band } of bands) {
                band.style.top = `${padding + row.first * lineHeight - editor.scrollTop}px`;
                band.style.height = `${(row.last - row.first + 1) * lineHeight}px`;
            }
        }

        const observer = new ResizeObserver(paint);

        const decoration = {
            dispose() {
                observer.disconnect();
                editor.removeEventListener("scroll", paint);
                editor.removeEventListener("input", onInput);
                layer.remove();
            }
        };

        function onInput() {
            clear(editor);
        }

        decorations.set(editor, decoration);

        observer.observe(editor);
        editor.addEventListener("scroll", paint);
        editor.addEventListener("input", onInput);

        if (select) {
            // Keep the exact native selection without taking focus
            // away from the History button or another active control.
            editor.setSelectionRange(ranges[0].start, ranges[0].end);
        }

        if (scroll) {
            const style = getComputedStyle(editor);
            const lineHeight = parseFloat(style.lineHeight) || 21;
            const padding = parseFloat(style.paddingTop) || 0;
            const top = padding + rows[0].first * lineHeight;

            editor.scrollTop = Math.max(0, top - editor.clientHeight * 0.2);
            editor.scrollLeft = 0;
        }

        window.LineEditor.refresh(editor);
        paint();

        return true;
    }

    const api = Object.freeze({ lineRange, reveal, clear, clearAll });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.HistoryRange = api;
})();