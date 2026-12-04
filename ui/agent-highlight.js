(() => {
    const { INVOCATION_PREFIX, START_MARKER, END_MARKER, INVALID_MARKER, findInvalidation } =
        typeof module !== "undefined" && module.exports
            ? require("../agent/protocol")
            : window.AgentProtocol;

    const nativeProfile = typeof module !== "undefined" && module.exports
        ? require("../shell/runtime-metadata").describePlatform(process.platform)
        : window.RuntimeMetadata.describePlatform(window.copyTerminal?.platform);

    const ALIASES = Object.freeze({
        js: "javascript", javascript: "javascript", mjs: "javascript", cjs: "javascript",
        ts: "typescript", typescript: "typescript", mts: "typescript", cts: "typescript",
        json: "json",
        html: "markup", htm: "markup", xml: "markup", svg: "markup", markup: "markup",
        css: "css",
        py: "python", python: "python",
        java: "java",
        cs: "csharp", csharp: "csharp", "c#": "csharp",
        ps1: "powershell", psm1: "powershell", psd1: "powershell",
        ps: "powershell", pwsh: "powershell", powershell: "powershell",
        sh: "bash", bash: "bash", zsh: "bash",
        sql: "sql",
        diff: "diff", patch: "diff",
        git: "git",
        text: null, txt: null, plain: null, plaintext: null
    });

    const FILE_TOOLS = new Set(["write", "replace", "overwrite-lines"]);

    function languageForLabel(label) {
        const name = String(label ?? "").trim().toLowerCase();

        return Object.hasOwn(ALIASES, name) ? ALIASES[name] : null;
    }

    function languageForPath(file) {
        const name = String(file ?? "").split(/[\\/]/).at(-1) ?? "";
        const dot = name.lastIndexOf(".");

        return dot >= 0 ? languageForLabel(name.slice(dot + 1)) : null;
    }

    function languageForTool(type, args = {}, label = "") {
        if (type === "pwsh") return "powershell";
        if (type === "exec") return nativeProfile.language;
        if (type === "bash") return "bash";
        if (type === "patch") return "diff";
        if (type === "git") return "git";

        if (label.trim()) return languageForLabel(label);
        if (FILE_TOOLS.has(type)) return languageForPath(args.path);

        return null;
    }

    function token(type, content) {
        return { type, content };
    }

    function tokenizeGit(text) {
        const tokens = [];
        let first = true;

        const pattern = /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[^\s"']+|\s+/g;

        for (const match of text.matchAll(pattern)) {
            const value = match[0];

            if (/^\s+$/.test(value)) {
                tokens.push(value);
                continue;
            }

            let type;

            if (value.startsWith('"') || value.startsWith("'")) {
                type = "string";
            } else if (value.startsWith("-")) {
                type = "parameter";
            } else if (first) {
                type = "function";
            }

            tokens.push(type ? token(type, value) : value);

            first = false;
        }

        return tokens;
    }

    function tokenizeArguments(text) {
        const tokens = [];
        const args = Object.create(null);
        let cursor = 0;

        while (cursor < text.length) {
            const rest = text.slice(cursor);
            const whitespace = rest.match(/^[ \t]+/)?.[0];

            if (whitespace) {
                tokens.push(whitespace);
                cursor += whitespace.length;
                continue;
            }

            if (text[cursor] === "`") {
                tokens.push(token("punctuation", "`"));
                cursor++;
                continue;
            }

            const key = rest.match(/^[A-Za-z_][\w-]*(?==)/)?.[0];

            if (!key) {
                const value = rest.match(/^[^ \t`]+/)?.[0] ?? text[cursor];

                tokens.push(value);
                cursor += value.length;
                continue;
            }

            tokens.push(token("agent-argument", key));
            tokens.push(token("operator", "="));

            cursor += key.length + 1;

            if (cursor >= text.length || /[ \t]/.test(text[cursor])) {
                continue;
            }

            const start = cursor;
            let decoded = "";

            if (text[cursor] === '"' || text[cursor] === "'") {
                const quote = text[cursor++];

                while (cursor < text.length) {
                    const char = text[cursor++];

                    if (char === quote) break;

                    if (char === "\\" && cursor < text.length &&
                        (text[cursor] === quote || text[cursor] === "\\")) {
                        decoded += text[cursor++];
                    } else {
                        decoded += char;
                    }
                }
            } else {
                while (cursor < text.length && !/[ \t`]/.test(text[cursor])) {
                    cursor++;
                }

                decoded = text.slice(start, cursor);
            }

            if (cursor === start) continue;

            const raw = text.slice(start, cursor);

            const type = /^(true|false)$/i.test(raw)
                ? "boolean"
                : /^-?\d+(?:\.\d+)?$/.test(raw)
                    ? "number"
                    : "string";

            tokens.push(token(type, raw));

            if (!Object.hasOwn(args, key)) args[key] = decoded;
        }

        return { tokens, args };
    }

    function tokenizeEmbedded(text, language, prism) {
        if (!text.length) return [];

        if (language === "git") return tokenizeGit(text);

        if (!language || !prism?.languages ||
            !Object.hasOwn(prism.languages, language)) {
            return [text];
        }

        return prism.tokenize(text, prism.languages[language]);
    }

    function splitLines(source) {
        return Array.from(source.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g))
            .filter(match => match[0].length)
            .map(match => ({ text: match[1], eol: match[2] }));
    }

    // Mirror the execution parser's structural fence and marker rules.
    // This scanner is tolerant: it does not validate execution arguments.
    function structuralText(text) {
        let value = text.trim();

        if (value.startsWith("\\")) {
            const candidate = value.slice(1);

            if (candidate.startsWith(INVOCATION_PREFIX) ||
                candidate.startsWith("@agent-") ||
                candidate.startsWith("@hotfix-") ||
                candidate.startsWith("```")) {
                value = candidate;
            }
        }

        if (value.endsWith("\\")) {
            value = value.slice(0, -1).trimEnd();
        }

        return value;
    }

    function openingFence(text) {
        const match = structuralText(text).match(/^(`{3,})([^`]*)$/);

        return match ? {
            length: match[1].length,
            label: match[2].trim()
        } : null;
    }

    function closingFence(text, length) {
        const value = structuralText(text);

        return /^`+$/.test(value) && value.length >= length;
    }

    function detectTransport(lines, startMarker, endMarker) {
        let fence = null;
        let start = -1;

        for (let i = 0; i < lines.length; i++) {
            const text = lines[i].text;

            if (fence) {
                if (closingFence(text, fence.length)) fence = null;
                continue;
            }

            const structural = structuralText(text);

            if (structural === startMarker && start < 0) {
                start = i;
                continue;
            }

            if (structural === endMarker && start >= 0) {
                if (lines.slice(start, i + 1).every(line => line.text.endsWith("\\"))) {
                    return { start, end: i };
                }

                return null;
            }

            fence = openingFence(text);
        }

        return null;
    }

    function decodeLine(line, escaped) {
        if (escaped) {
            return {
                text: line.text.slice(0, -1),
                suffix: "\\",
                eol: line.eol
            };
        }

        return { text: line.text, suffix: "", eol: line.eol };
    }

    function tokenizeHeader(text, prism) {
        const leading = text.match(/^[ \t]*/)[0];
        let cursor = leading.length;

        if (text[cursor] === "\\" &&
            text.startsWith(INVOCATION_PREFIX, cursor + 1)) {
            cursor++;
        }

        if (!text.startsWith(INVOCATION_PREFIX, cursor)) return null;

        const nameStart = cursor + INVOCATION_PREFIX.length;
        const name = text.slice(nameStart).match(/^[A-Za-z][\w-]*/)?.[0] ?? "";
        const type = name.toLowerCase();
        const prefix = text.slice(0, cursor);
        const invocation = text.slice(cursor, nameStart + name.length);
        const remainder = text.slice(nameStart + name.length);

        const tokens = [
            prefix,
            token(type === "section" ? "agent-directive" : "agent-tool", invocation)
        ];

        if (type === "git" || type === "exec") {
            tokens.push(...tokenizeEmbedded(
                remainder, languageForTool(type), prism
            ));

            return { type, args: {}, tokens };
        }

        if (type === "echo" || type === "allowed-roots") {
            tokens.push(remainder);

            return { type, args: {}, tokens };
        }

        if (type === "verify-root" || type === "switch-root") {
            const match = /^([ \t]*)("[^"\0]+")([ \t]*)$/.exec(remainder);

            if (!match) {
                // Leave malformed positional arguments intact. The
                // authoritative parser supplies the syntax diagnostic.
                tokens.push(remainder);

                return { type, args: {}, tokens };
            }

            tokens.push(match[1], token("string", match[2]), match[3]);

            return {
                type,
                args: { path: match[2].slice(1, -1) },
                tokens
            };
        }

        const parsed = tokenizeArguments(remainder);

        tokens.push(...parsed.tokens);

        return { type, args: parsed.args, tokens };
    }

    // Reinsert transport backslashes into a token tree after tokenizing
    // the decoded payload as a complete multiline source document.
    function restoreTransport(tokens, offsets) {
        if (!offsets.length) return tokens;

        let position = 0;
        let nextOffset = 0;

        function walk(value) {
            if (Array.isArray(value)) {
                return value.map(walk);
            }

            if (typeof value === "string") {
                const end = position + value.length;
                const result = [];
                let cursor = 0;

                while (nextOffset < offsets.length && offsets[nextOffset] <= end) {
                    const index = offsets[nextOffset++] - position;

                    result.push(value.slice(cursor, index));
                    result.push(token("agent-transport", "\\"));

                    cursor = index;
                }

                result.push(value.slice(cursor));
                position = end;

                return result.length === 1 ? result[0] : result;
            }

            return {
                type: value.type,
                alias: value.alias,
                content: walk(value.content)
            };
        }

        const result = walk(tokens);

        while (nextOffset < offsets.length && offsets[nextOffset] === position) {
            result.push(token("agent-transport", "\\"));
            nextOffset++;
        }

        if (nextOffset !== offsets.length) {
            throw new Error("Unable to restore highlighted transport text.");
        }

        return result;
    }

    function tokenizePayload(lines, language, prism) {
        const offsets = [];
        const parts = [];
        let length = 0;

        for (const line of lines) {
            parts.push(line.text);
            length += line.text.length;

            if (line.suffix) offsets.push(length);

            parts.push(line.eol);
            length += line.eol.length;
        }

        const decoded = parts.join("");
        const tokens = tokenizeEmbedded(decoded, language, prism);

        return restoreTransport(tokens, offsets);
    }

    // Invalidation overrides ordinary structural and embedded-language
    // highlighting without altering the original source or fence metadata.
    function markInvalidations(source, tokens) {
        if (findInvalidation(source) === null) return tokens;

        const ranges = [];

        for (const line of source.matchAll(/[^\r\n]+/g)) {
            const offset = findInvalidation(line[0]);

            if (offset !== null) {
                const start = line.index + offset;
                ranges.push({ start, end: start + INVALID_MARKER.length });
            }
        }

        let position = 0;
        let rangeIndex = 0;

        function walk(value) {
            if (Array.isArray(value)) return value.map(walk);

            if (typeof value !== "string") {
                return { ...value, content: walk(value.content) };
            }

            const start = position;
            const end = start + value.length;
            position = end;

            while (rangeIndex < ranges.length && ranges[rangeIndex].end <= start) {
                rangeIndex++;
            }

            if (rangeIndex >= ranges.length || ranges[rangeIndex].start >= end) {
                return value;
            }

            const result = [];
            let cursor = start;

            while (rangeIndex < ranges.length && ranges[rangeIndex].start < end) {
                const range = ranges[rangeIndex];
                const from = Math.max(cursor, range.start);
                const to = Math.min(end, range.end);

                if (from > cursor) result.push(value.slice(cursor - start, from - start));

                if (to > from) {
                    result.push(token("agent-invalid", value.slice(from - start, to - start)));
                }

                cursor = to;

                if (range.end > end) break;

                rangeIndex++;
            }

            if (cursor < end) result.push(value.slice(cursor - start));

            return result;
        }

        return walk(tokens);
    }

    function tokenizeAgent(source, prism, mode = "agent") {
        if (mode !== "agent" && mode !== "hotfix") {
            throw new Error(`Unknown syntax protocol: ${mode}`);
        }

        const hotfix = mode === "hotfix";
        const startMarker = hotfix ? "@hotfix-start" : START_MARKER;
        const endMarker = hotfix ? "@hotfix-end" : END_MARKER;

        const lines = splitLines(source);
        const transport = detectTransport(lines, startMarker, endMarker);
        const output = [];

        let active = false;
        let finished = false;
        let pending = null;
        let fence = null;
        let payload = [];

        function emit(tokens, line) {
            output.push(...tokens);

            if (line.suffix) {
                output.push(token("agent-transport", line.suffix));
            }

            output.push(line.eol);
        }

        function flushPayload(complete = false) {
            let tokens = tokenizePayload(payload, fence.language, prism);

            if (pending?.type === "replace") {
                if (complete && pending.remaining === 2) {
                    pending.comparison = {
                        index: output.length,
                        tokens
                    };
                } else if (complete && pending.remaining === 1 && pending.comparison) {
                    const projection = typeof module !== "undefined" && module.exports
                        ? require("./highlight-projection")
                        : window.HighlightProjection;

                    const previous = pending.comparison;

                    if (projection) {
                        const highlighted = projection.highlightReplacement(previous.tokens, tokens, true);

                        output[previous.index] = token("replace-payload", highlighted.before);
                        tokens = highlighted.after;
                    }
                }

                tokens = [token("replace-payload", tokens)];
            }

            output.push(...tokens);
            payload = [];
        }

        for (let i = 0; i < lines.length; i++) {
            const escaped = transport && i >= transport.start && i <= transport.end;
            const line = decodeLine(lines[i], escaped);
            const structural = structuralText(line.text);

            if (fence) {
                if (closingFence(line.text, fence.length)) {
                    flushPayload(true);

                    emit([token("agent-fence", line.text)], line);

                    fence = null;

                    if (pending && --pending.remaining === 0) {
                        pending = null;
                    }
                } else {
                    payload.push(line);
                }

                continue;
            }

            if (structural === startMarker || structural === endMarker) {
                if (structural === startMarker && !finished) active = true;

                if (structural === endMarker) {
                    active = false;
                    finished = true;
                }

                pending = null;

                emit([token("agent-boundary", line.text)], line);
                continue;
            }

            const opening = openingFence(line.text);

            if (opening) {
                const tool = active ? pending : null;

                fence = {
                    length: opening.length,
                    language: languageForTool(tool?.type, tool?.args, opening.label)
                };

                const openingToken = token("agent-fence", line.text);

                if (tool?.type === "replace") {
                    openingToken.focusGroup = tool.focusGroup;
                }

                emit([openingToken], line);
                continue;
            }

            const header = active ? tokenizeHeader(line.text, prism) : null;

            if (header) {
                const { type, args, tokens } = header;

                let remaining = 0;

                if (type === "replace" ||
                    (type === "overwrite-lines" && args.expectedRange === "true")) {
                    remaining = 2;
                } else if (FILE_TOOLS.has(type) || type === "patch" || type === "pwsh" || type === "bash") {
                    remaining = 1;
                }

                pending = remaining ? { type, args, remaining, focusGroup: i } : null;

                emit(tokens, line);
                continue;
            }

            if (line.text.trim()) pending = null;

            emit([line.text], line);
        }

        // An unclosed fence is normal while editing. Highlight everything
        // currently inside it without treating its content as invocations.
        if (fence) flushPayload();

        return hotfix ? output : markInvalidations(source, output);
    }

    const api = {
        languageForLabel,
        languageForPath,
        languageForTool,
        tokenizeGit,
        tokenizeArguments,
        tokenizeHeader,
        tokenizeAgent
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.AgentHighlight = api;
    }
})();