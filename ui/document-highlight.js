(() => {
    function create({ getMode, getParts, getEditors, shellLanguage }) {
        const {
            REGION_KEYS, projectSources, projectTokens, getLineNumberLayout,
            partitionAgentTokens, getFocusedBlock, applyAgentFocus
        } = window.HighlightProjection;

        const highlighter = window.SyntaxHighlight;
        const dom = window.document;

        let timer = null;
        let revision = 0;
        let previous = null;
        let cached = null;
        let disposed = false;
        let lastSelection = null;

        function snapshot() {
            const mode = getMode();
            const parts = getParts(mode);

            return {
                mode,
                parts: Object.fromEntries(REGION_KEYS.map(key => [key, parts[key]])),
                editors: getEditors(mode)
            };
        }

        function sameSource(a, b) {
            return a && b && a.mode === b.mode &&
                REGION_KEYS.every(key =>
                    a.parts[key] === b.parts[key] &&
                    a.editors[key] === b.editors[key]);
        }

        function cancel() {
            revision++;

            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }

        function clear(editors) {
            if (!editors) return;

            for (const key of REGION_KEYS) {
                window.LineEditor.setProjection(editors[key], null);
            }
        }

        function rememberSelection(next, editor = dom.activeElement) {
            if (next.mode !== "agent" && next.mode !== "hotfix") {
                lastSelection = null;
                return;
            }

            const key = REGION_KEYS.find(key => next.editors[key] === editor);

            if (key) {
                lastSelection = {
                    key, editor,
                    source: next.parts[key],
                    start: editor.selectionStart,
                    end: editor.selectionEnd
                };
            } else if (lastSelection &&
                (next.editors[lastSelection.key] !== lastSelection.editor ||
                    next.parts[lastSelection.key] !== lastSelection.source)) {
                // An externally replaced document must not inherit stale offsets.
                lastSelection = null;
            }
        }

        function activeBlock(entry) {
            if (!entry.segments) return null;

            rememberSelection(entry.snapshot);

            if (!lastSelection) return null;

            const { key, start, end } = lastSelection;
            const region = entry.document.regions[key];

            return getFocusedBlock(
                entry.segments,
                region.viewStart + start,
                region.viewStart + end
            );
        }

        function paint(entry) {
            const focused = activeBlock(entry);

            if (entry.painted && entry.focused === focused) return;

            const tokens = entry.segments
                ? applyAgentFocus(entry.segments, focused)
                : entry.tokens;

            const projected = projectTokens(entry.document, tokens);

            for (const key of REGION_KEYS) {
                window.LineEditor.setProjection(
                    entry.snapshot.editors[key], projected[key]
                );
            }

            entry.focused = focused;
            entry.painted = true;
        }

        function refreshFocus() {
            if (disposed) return;

            const next = snapshot();
            rememberSelection(next);

            if (!cached || !cached.segments) return;
            if (!sameSource(cached.snapshot, next)) return;

            try {
                paint(cached);
            } catch {
                clear(cached.snapshot.editors);
                cached = null;
            }
        }

        function onFocusChange(event) {
            if (disposed) return;

            const next = snapshot();

            // Capture the departing editor before focus moves to a Menu
            // control, toolbar button or another non-input element.
            if (event.type === "focusout" &&
                REGION_KEYS.some(key => next.editors[key] === event.target)) {
                rememberSelection(next, event.target);
            }

            queueMicrotask(refreshFocus);
        }

        function refresh() {
            if (disposed) return;

            const next = snapshot();
            rememberSelection(next);

            if (sameSource(previous, next)) {
                refreshFocus();
                return;
            }

            cancel();
            cached = null;

            // Colors from another execution mode are not meaningful,
            // even when the visible source characters happen to match.
            if (previous && previous.mode !== next.mode) {
                clear(previous.editors);
                clear(next.editors);
            }

            previous = next;

            const document = projectSources(next.parts);
            const numbering = getLineNumberLayout(document);

            for (const key of REGION_KEYS) {
                const region = numbering.regions[key];

                window.LineEditor.setLineNumbers(
                    next.editors[key], region.firstLine, numbering.digits,
                    region.unnumberedRows
                );
            }

            const container = window.LineEditor.getContainer(next.editors.raw);
            const workspace = container.closest(".workspace-document");
            const gutterWidth = container.style.getPropertyValue("--line-editor-gutter-width");

            if (workspace && gutterWidth) {
                workspace.style.setProperty("--workspace-gutter-width", gutterWidth);
            }

            const language = next.mode === "shell" ? shellLanguage : next.mode;

            if (!document.text || !highlighter.withinLimits(document.text)) {
                clear(next.editors);
                return;
            }

            const currentRevision = revision;

            timer = setTimeout(() => {
                timer = null;

                if (disposed || currentRevision !== revision) return;

                if (!sameSource(next, snapshot())) {
                    refresh();
                    return;
                }

                try {
                    const tokens = highlighter.tokenize(document.text, language, window.Prism);

                    if (tokens === null) {
                        clear(next.editors);
                        return;
                    }

                    cached = {
                        snapshot: next,
                        document,
                        tokens,
                        segments: next.mode === "agent" || next.mode === "hotfix"
                            ? partitionAgentTokens(tokens)
                            : null,
                        focused: null,
                        painted: false
                    };

                    paint(cached);
                } catch {
                    cached = null;
                    clear(next.editors);
                }
            }, highlighter.LIMITS.debounceMs);
        }

        function dispose() {
            if (disposed) return;

            disposed = true;
            cancel();

            dom.removeEventListener("selectionchange", refreshFocus);
            dom.removeEventListener("focusin", onFocusChange);
            dom.removeEventListener("focusout", onFocusChange);

            clear(previous?.editors);
            previous = null;
            cached = null;
            lastSelection = null;
        }

        dom.addEventListener("selectionchange", refreshFocus);
        dom.addEventListener("focusin", onFocusChange);
        dom.addEventListener("focusout", onFocusChange);

        return { refresh, dispose };
    }

    window.DocumentHighlight = { create };
})();