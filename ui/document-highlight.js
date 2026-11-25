(() => {
    function create({ getMode, getParts, getEditors }) {
        const { REGION_KEYS, projectSources, projectTokens } = window.HighlightProjection;
        const highlighter = window.SyntaxHighlight;

        let timer = null;
        let revision = 0;
        let previous = null;
        let disposed = false;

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

        function refresh() {
            if (disposed) return;

            const next = snapshot();

            if (sameSource(previous, next)) return;

            cancel();

            // Colors from another execution mode are not meaningful,
            // even when the visible source characters happen to match.
            if (previous && previous.mode !== next.mode) {
                clear(previous.editors);
                clear(next.editors);
            }

            previous = next;

            const document = projectSources(next.parts);
            const language = next.mode === "agent" ? "agent" : "powershell";

            if (!document.text || !highlighter.withinLimits(document.text)) {
                clear(next.editors);
                return;
            }

            const currentRevision = revision;

            timer = setTimeout(() => {
                timer = null;

                if (disposed || currentRevision !== revision) return;

                // Programmatic source changes must not allow an outdated
                // document projection to overwrite current editor colors.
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

                    const projected = projectTokens(document, tokens);

                    for (const key of REGION_KEYS) {
                        window.LineEditor.setProjection(next.editors[key], projected[key]);
                    }
                } catch {
                    clear(next.editors);
                }
            }, highlighter.LIMITS.debounceMs);
        }

        function dispose() {
            if (disposed) return;

            disposed = true;
            cancel();
            clear(previous?.editors);
            previous = null;
        }

        return { refresh, dispose };
    }

    window.DocumentHighlight = { create };
})();