(() => {
    const LIMITS = Object.freeze({
        maxChars: 200000,
        maxLines: 5000,
        maxLineLength: 10000,
        maxNodes: 50000,
        maxDepth: 64,
        debounceMs: 100
    });

    function withinLimits(text) {
        if (typeof text !== "string" || text.length > LIMITS.maxChars) {
            return false;
        }

        let lines = 1;
        let lineLength = 0;

        for (let i = 0; i < text.length; i++) {
            const char = text[i];

            if (char === "\r" || char === "\n") {
                if (char === "\r" && text[i + 1] === "\n") i++;

                lines++;
                lineLength = 0;

                if (lines > LIMITS.maxLines) return false;
            } else {
                lineLength++;

                if (lineLength > LIMITS.maxLineLength) return false;
            }
        }

        return true;
    }

    function tokenize(text, language, prism) {
        if (!language || !withinLimits(text)) return null;

        if (language === "agent" || language === "hotfix" || language === "git") {
            const highlighter = typeof module !== "undefined" && module.exports
                ? require("./agent-highlight")
                : window.AgentHighlight;

            if (!highlighter) return null;

            return language === "git"
                ? highlighter.tokenizeGit(text)
                : highlighter.tokenizeAgent(text, prism, language);
        }

        const languages = prism?.languages;

        if (!languages || !Object.hasOwn(languages, language)) return null;

        const grammar = languages[language];

        if (!grammar || typeof grammar !== "object") return null;

        return prism.tokenize(text, grammar);
    }

    function renderTokens(tokens, document, expectedText) {
        const fragment = document.createDocumentFragment();
        let nodeCount = 0;
        let position = 0;
        let decorationBudget = 4000000;

        function createSpan(value, extraClass = null) {
            const span = document.createElement("span");
            const aliases = Array.isArray(value.alias) ? value.alias : [value.alias];

            span.className = [
                "syntax-token",
                ...[value.type, ...aliases, extraClass]
                    .filter(name => typeof name === "string" && /^[a-zA-Z0-9_-]+$/.test(name))
                    .map(name => `syntax-${name}`)
            ].join(" ");

            return span;
        }

        function append(parent, value, depth) {
            if (depth > LIMITS.maxDepth) {
                throw new Error("Highlight token nesting limit exceeded.");
            }

            if (Array.isArray(value)) {
                for (const item of value) append(parent, item, depth + 1);
                return;
            }

            if (++nodeCount > LIMITS.maxNodes) {
                throw new Error("Highlight node limit exceeded.");
            }

            if (typeof value === "string") {
                parent.append(document.createTextNode(value));
                position += value.length;
                return;
            }

            if (!value || typeof value.type !== "string") {
                throw new Error("Invalid highlight token.");
            }

            if (value.type === "replace-removed" || value.type === "replace-added") {
                const projection = typeof module !== "undefined" && module.exports
                    ? require("./highlight-projection")
                    : window.HighlightProjection;

                const start = position;
                const length = projection.flattenTokens(value.content).length;
                const parts = projection.getReplacementDecorationParts(expectedText, start, start + length);

                // Bound repeated token slicing independently of diff
                // calculation. Large ranges retain ordinary decoration.
                const cost = length * parts.length;

                if (parts.length && cost <= decorationBudget &&
                    (parts.length > 1 || parts[0].kind !== null)) {
                    decorationBudget -= cost;

                    for (const [index, part] of parts.entries()) {
                        if (index && ++nodeCount > LIMITS.maxNodes) {
                            throw new Error("Highlight node limit exceeded.");
                        }

                        const extraClass = part.kind ? `replace-${part.kind}` : null;
                        const span = createSpan(value, extraClass);

                        const content = parts.length === 1 ? value.content
                            : projection.sliceTokens(value.content, part.start - start, part.end - start);

                        append(span, content, depth + 1);
                        parent.append(span);
                    }

                    return;
                }
            }

            const span = createSpan(value);

            append(span, value.content, depth + 1);
            parent.append(span);
        }

        append(fragment, tokens, 0);

        // Highlighting is accepted only if it reproduces every source
        // character. DOM nodes are constructed as text, never as HTML.
        if (fragment.textContent !== expectedText) {
            throw new Error("Highlighted text does not match editor text.");
        }

        return fragment;
    }

    function render(text, language, prism, document, onTokens) {
        try {
            const tokens = tokenize(text, language, prism);

            if (tokens === null) return null;

            const fragment = renderTokens(tokens, document, text);

            onTokens?.(tokens);

            return fragment;
        } catch {
            // Unsupported, malformed or overly expensive token trees
            // must never disable the ordinary editor.
            return null;
        }
    }

    const api = { LIMITS, withinLimits, tokenize, renderTokens, render };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.SyntaxHighlight = api;
    }
})();