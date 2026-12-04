(() => {
    const commonJS = typeof module !== "undefined" && module.exports;

    const SyntaxHighlight = commonJS ? require("./syntax-highlight") : window.SyntaxHighlight;
    const HighlightProjection = commonJS ? require("./highlight-projection") : window.HighlightProjection;
    const AnsiHighlight = commonJS ? require("./ansi-highlight") : window.AnsiHighlight;
    const AgentHighlight = commonJS ? require("./agent-highlight") : window.AgentHighlight;

    const MAX_SPANS = 20000;
    const MAX_TOKENS = 20000;

    const KINDS = new Set([
        "structural", "compression", "truncation",
        "error", "warning", "success", "code"
    ]);

    function validLanguage(language) {
        return typeof language === "string"
            && /^(?:file:[a-z0-9+#-]{1,16}|git-status|git-diff)$/.test(language);
    }

    function token(type, content) {
        return { type, content };
    }

    function validateSpans(text, spans) {
        if (!Array.isArray(spans) || spans.length > MAX_SPANS) return false;

        let previousEnd = 0;

        for (const span of spans) {
            if (!span || !KINDS.has(span.kind)
                || (span.kind === "code" && !validLanguage(span.language))
                || !Number.isSafeInteger(span.start)
                || !Number.isSafeInteger(span.end)
                || span.start < previousEnd
                || span.end <= span.start
                || span.end > text.length) {
                return false;
            }

            previousEnd = span.end;
        }

        return true;
    }

    function classifyStructuralLine(line) {
        if (/^={5,}\s+(?:RUN PREFIX|RUN OUTPUT|RUN SUFFIX|END RUN)\s+={5,}$/.test(line)) {
            return "output-heading";
        }

        if (/^\[Error\](?:\s|$)/i.test(line) ||
            /^\[(?:Tool|Agent|Process|Cleanup|Input|PowerShell|read|write|replace|delete|patch|git|exec|pwsh|bash|search|tree|help|overwrite-lines) error\](?:\s|$)/i.test(line)) {
            return "output-error";
        }

        if (/^\[(?:Process warning|Section timeout|Error policy)\](?:\s|$)/i.test(line)) {
            return "output-warning";
        }

        const exit = /^\[(?:exec|pwsh|bash|git) exit (-?\d+)\]$/i.exec(line)
            ?? /^Exit code:\s*(-?\d+)$/.exec(line);

        if (exit) {
            return Number(exit[1]) === 0 ? "output-success" : "output-error";
        }

        if (/^Signal:\s*none$/.test(line)) return "output-metadata";

        if (/^Signal:\s*\S+/.test(line)) return "output-warning";

        return "output-metadata";
    }

    function tokenizeStructural(text, prism) {
        const tokens = [];

        for (const match of text.matchAll(/[^\r\n]+|\r\n|\r|\n/g)) {
            const line = match[0];

            if (/^[\r\n]+$/.test(line)) {
                tokens.push(line);
                continue;
            }

            const invocation = /^(\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?[ \t]+)?(~~:.*)$/.exec(line);

            if (invocation) {
                const header = AgentHighlight.tokenizeHeader(invocation[2], prism);

                if (header) {
                    if (invocation[1]) {
                        tokens.push(token("output-metadata", invocation[1]));
                    }

                    tokens.push(...header.tokens);
                    continue;
                }
            }

            tokens.push(token(classifyStructuralLine(line), line));
        }

        return tokens;
    }

    function tokenizeGitStatus(text) {
        const tokens = [];

        for (const match of text.matchAll(/[^\r\n]+|\r\n|\r|\n/g)) {
            const line = match[0];

            const porcelain = /^([ MADRCUT?!]{2})( )(.+)$/.exec(line);

            if (porcelain && porcelain[1].trim()) {
                const status = porcelain[1];

                const kind = /U|AA|DD/.test(status) ? "warning"
                    : status === "??" ? "warning"
                    : status === "!!" ? "metadata"
                    : status.includes("D") ? "error"
                    : /[AR]/.test(status) ? "success"
                    : "warning";

                tokens.push(token(`output-${kind}`, status),
                    porcelain[2], porcelain[3]);

                continue;
            }

            const label = /^([ \t]*)(modified:|new file:|deleted:|renamed:|copied:|both modified:)([ \t]*)(.*)$/.exec(line);

            if (label) {
                const kind = label[2] === "deleted:" ? "error"
                    : /^(?:new file|renamed|copied):$/.test(label[2]) ? "success"
                    : "warning";

                tokens.push(label[1], token(`output-${kind}`, label[2]),
                    label[3], label[4]);

                continue;
            }

            if (/^(?:On branch |## |Changes to be committed:|Changes not staged for commit:|Untracked files:|Unmerged paths:)/.test(line)) {
                tokens.push(token("output-heading", line));
            } else if (/^nothing to commit, working tree clean$/.test(line)) {
                tokens.push(token("output-success", line));
            } else {
                tokens.push(line);
            }
        }

        return tokens;
    }

    function tokenizeCode(text, hint, prism) {
        // ANSI-formatted output takes precedence over source grammars.
        // Control sequences must not become executable markup.
        if (/[\x1b\u0090\u0098\u009b\u009d\u009e\u009f]/.test(text)) {
            return AnsiHighlight.tokenizeAnsi(text)?.tokens ?? [text];
        }

        if (hint === "git-status") return tokenizeGitStatus(text);

        const language = hint === "git-diff" ? "diff"
            : AgentHighlight.languageForLabel(hint.slice("file:".length));

        let prefix = "";
        let source = text;

        if (hint === "git-diff") {
            const header = /^diff --(?:git|cc|combined) .+$/m.exec(text);

            if (!header) return [text];

            prefix = text.slice(0, header.index);
            source = text.slice(header.index);
        }

        try {
            const tokens = SyntaxHighlight.tokenize(source, language, prism);

            if (!tokens || HighlightProjection.flattenTokens(tokens) !== source) {
                return [text];
            }

            return prefix ? [prefix, ...tokens] : tokens;
        } catch {
            return [text];
        }
    }

    function tokenizeOutput(text, spans = [], prism) {
        if (!SyntaxHighlight.withinLimits(text)) return null;
        if (!validateSpans(text, spans)) return null;

        const tokens = [];
        let cursor = 0;
        let foreground = null;

        function appendOrdinary(value) {
            if (!value) return true;

            const result = AnsiHighlight.tokenizeAnsi(value, foreground);

            if (!result) return false;

            for (const item of result.tokens) tokens.push(item);

            foreground = result.foreground;

            return tokens.length <= MAX_TOKENS;
        }

        for (const span of spans) {
            if (!appendOrdinary(text.slice(cursor, span.start))) return null;

            const value = text.slice(span.start, span.end);

            // Generated output metadata has priority over inherited ANSI
            // styling. Resume following ordinary output with default color.
            foreground = null;

            if (span.kind === "structural") {
                for (const item of tokenizeStructural(value, prism)) tokens.push(item);
            } else if (span.kind === "code") {
                for (const item of tokenizeCode(value, span.language, prism)) tokens.push(item);
            } else {
                tokens.push(token(`output-${span.kind}`, value));
            }

            if (tokens.length > MAX_TOKENS) return null;

            cursor = span.end;
        }

        if (!appendOrdinary(text.slice(cursor))) return null;

        if (HighlightProjection.flattenTokens(tokens) !== text) return null;

        return tokens;
    }

    const api = Object.freeze({
        tokenizeOutput, tokenizeStructural, classifyStructuralLine,
        validateSpans, tokenizeCode, tokenizeGitStatus, MAX_SPANS, MAX_TOKENS
    });

    if (commonJS) module.exports = api;
    else window.OutputHighlight = api;
})();