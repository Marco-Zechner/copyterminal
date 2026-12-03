(() => {
    const MAX_MIRROR_LENGTH = 250_000;
    const MAX_DECORATED_MATCHES = 1000;
    const decorations = new Map();

    function clear(editor) {
        const previous = decorations.get(editor);

        if (!previous) return;

        previous.dispose();
        decorations.delete(editor);
    }

    function clearAll() {
        for (const editor of decorations.keys()) clear(editor);
    }

    function retain(editors) {
        for (const editor of decorations.keys()) {
            if (!editors.has(editor)) clear(editor);
        }
    }

    function lineAt(text, offset) {
        let line = 0;
        let position = text.indexOf("\n");

        while (position !== -1 && position < offset) {
            line++;
            position = text.indexOf("\n", position + 1);
        }

        return line;
    }

    function sameRanges(a, b) {
        return a.length === b.length && a.every((range, index) =>
            range.start === b[index].start && range.end === b[index].end &&
            range.current === b[index].current);
    }

    function show(editor, ranges, { reveal = false } = {}) {
        const text = editor.value;
        const wrapper = window.LineEditor.getContainer(editor);

        if (!wrapper || wrapper === editor || !ranges.length ||
            !editor.clientWidth || !editor.clientHeight) {
            clear(editor);
            return false;
        }

        const valid = ranges.every((range, index) =>
            Number.isSafeInteger(range.start) &&
            Number.isSafeInteger(range.end) &&
            range.start >= 0 && range.end > range.start &&
            range.end <= text.length &&
            (index === 0 || range.start >= ranges[index - 1].end));

        if (!valid) {
            clear(editor);
            return false;
        }

        const existing = decorations.get(editor);

        if (existing?.text === text && sameRanges(existing.ranges, ranges)) {
            if (reveal) existing.reveal();
            return true;
        }

        clear(editor);

        const current = ranges.find(range => range.current);
        const useMirror = text.length <= MAX_MIRROR_LENGTH;

        const layer = document.createElement("div");
        layer.className = "workspace-find-decoration";
        layer.setAttribute("aria-hidden", "true");
        layer.dataset.mapping = useMirror ? "exact" : "line";

        let content = null;
        let currentMark = null;
        let currentLine = null;

        if (useMirror) {
            content = document.createElement("pre");
            content.className = "workspace-find-decoration-content";

            const visible = ranges.slice(0, MAX_DECORATED_MATCHES);

            if (current && !visible.includes(current)) {
                visible.push(current);
                visible.sort((a, b) => a.start - b.start);
            }

            const fragment = document.createDocumentFragment();
            let offset = 0;

            for (const range of visible) {
                fragment.append(document.createTextNode(text.slice(offset, range.start)));

                const mark = document.createElement("mark");

                mark.textContent = text.slice(range.start, range.end);
                mark.dataset.current = String(Boolean(range.current));

                if (range.current) currentMark = mark;

                fragment.append(mark);
                offset = range.end;
            }

            fragment.append(document.createTextNode(text.slice(offset) + "\u200b"));
            content.append(fragment);
            layer.append(content);
        } else if (current) {
            currentLine = lineAt(text, current.start);

            currentMark = document.createElement("div");
            currentMark.className = "workspace-find-line";
            currentMark.dataset.current = "true";

            layer.append(currentMark);
        } else {
            return false;
        }

        wrapper.append(layer);

        function paint() {
            if (editor.value !== text) {
                clear(editor);
                return;
            }

            const style = getComputedStyle(editor);

            layer.style.left = `${editor.offsetLeft + editor.clientLeft}px`;
            layer.style.top = `${editor.offsetTop + editor.clientTop}px`;
            layer.style.width = `${editor.clientWidth}px`;
            layer.style.height = `${editor.clientHeight}px`;

            if (content) {
                for (const property of [
                    "fontFamily", "fontSize", "fontWeight", "fontStyle",
                    "fontStretch", "fontVariant", "fontKerning",
                    "fontFeatureSettings", "fontVariantLigatures",
                    "lineHeight", "letterSpacing", "wordSpacing",
                    "tabSize", "direction", "textAlign", "textIndent",
                    "textRendering", "paddingTop", "paddingRight",
                    "paddingBottom", "paddingLeft"
                ]) {
                    content.style[property] = style[property];
                }

                content.style.minWidth = `${editor.clientWidth}px`;
                content.style.transform =
                    `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
            } else if (currentMark) {
                const lineHeight = parseFloat(style.lineHeight) || 21;
                const padding = parseFloat(style.paddingTop) || 0;

                currentMark.style.top =
                    `${padding + currentLine * lineHeight - editor.scrollTop}px`;

                currentMark.style.height = `${lineHeight}px`;
            }
        }

        function revealCurrent() {
            if (!current || editor.value !== text) return;

            editor.setSelectionRange(current.start, current.end);

            paint();

            if (currentMark && content) {
                const mark = currentMark.getClientRects()[0];
                const bounds = layer.getBoundingClientRect();

                if (mark) {
                    if (mark.top < bounds.top || mark.bottom > bounds.bottom) {
                        editor.scrollTop +=
                            mark.top - bounds.top - editor.clientHeight * 0.2;
                    }

                    if (mark.left < bounds.left || mark.left >= bounds.right) {
                        editor.scrollLeft +=
                            mark.left - bounds.left - editor.clientWidth * 0.15;
                    }
                }
            } else {
                const style = getComputedStyle(editor);
                const lineHeight = parseFloat(style.lineHeight) || 21;
                const line = currentLine ?? lineAt(text, current.start);
                const padding = parseFloat(style.paddingTop) || 0;

                editor.scrollTop = Math.max(0,
                    padding + line * lineHeight - editor.clientHeight * 0.2);

                // Bound measurement work for unusually long physical lines.
                // Exact native selection is retained even beyond this limit.
                const lineStart = text.lastIndexOf("\n", current.start - 1) + 1;
                const prefixLength = current.start - lineStart;

                if (prefixLength <= MAX_MIRROR_LENGTH) {
                    const prefix = text.slice(lineStart, current.start);

                    const measurement = document.createElement("span");
                    measurement.style.position = "absolute";
                    measurement.style.visibility = "hidden";
                    measurement.style.whiteSpace = "pre";
                    measurement.style.font = style.font;
                    measurement.style.letterSpacing = style.letterSpacing;
                    measurement.style.wordSpacing = style.wordSpacing;
                    measurement.style.tabSize = style.tabSize;
                    measurement.textContent = prefix;

                    layer.append(measurement);

                    const width = measurement.getBoundingClientRect().width;

                    measurement.remove();

                    if (width < editor.scrollLeft ||
                        width >= editor.scrollLeft + editor.clientWidth) {
                        editor.scrollLeft = Math.max(0,
                            width - editor.clientWidth * 0.15);
                    }
                }
            }

            window.LineEditor.refresh(editor);
            paint();
        }

        function onInput() {
            clear(editor);
        }

        const observer = new ResizeObserver(paint);

        const decoration = {
            text,
            ranges: ranges.map(range => ({ ...range })),
            reveal: revealCurrent,

            dispose() {
                observer.disconnect();
                editor.removeEventListener("scroll", paint);
                editor.removeEventListener("input", onInput);
                layer.remove();
            }
        };

        decorations.set(editor, decoration);

        observer.observe(editor);

        editor.addEventListener("scroll", paint, { passive: true });
        editor.addEventListener("input", onInput);

        paint();

        if (reveal) revealCurrent();

        return true;
    }

    window.WorkspaceFindDecoration = Object.freeze({
        show, clear, clearAll, retain,
        MAX_MIRROR_LENGTH, MAX_DECORATED_MATCHES
    });
})();