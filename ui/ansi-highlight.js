(() => {
    const MAX_TOKENS = 20000;

    function applySgr(parameters, foreground) {
        if (!/^\d*(?:;\d*)*$/.test(parameters)) return foreground;

        const codes = parameters.split(";").map(value => value === "" ? 0 : Number(value));

        // Extended color parameters have their own argument structure.
        // Do not accidentally interpret RGB components as SGR commands.
        if (codes.some(code => [38, 48, 58].includes(code))) return foreground;

        for (const code of codes) {
            if (code === 0 || code === 39) {
                foreground = null;
            } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
                foreground = code;
            }
        }

        return foreground;
    }

    function tokenizeAnsi(text, initialForeground = null) {
        if (typeof text !== "string") return null;

        let foreground = initialForeground;
        let cursor = 0;
        const tokens = [];

        function append(value, type = null) {
            if (!value) return;

            tokens.push(type ? { type, content: value } : value);
        }

        function appendText(value) {
            append(value, foreground === null ? null : `ansi-fg-${foreground}`);
        }

        // Recognize control sequence introducers and control strings.
        // Nothing here is executed, rendered as HTML or used as a URL.
        const controls = /[\x1b\u0090\u0098\u009b\u009d\u009e\u009f]/g;

        while (cursor < text.length) {
            controls.lastIndex = cursor;

            const match = controls.exec(text);

            if (!match) {
                appendText(text.slice(cursor));
                break;
            }

            appendText(text.slice(cursor, match.index));

            const start = match.index;
            const introducer = match[0];
            const escaped = introducer === "\x1b";
            const next = escaped ? text[start + 1] : introducer;

            let end = start + (escaped ? 2 : 1);
            let sgr = null;

            if (next === "[" || next === "\u009b") {
                const parameterStart = end;

                while (end < text.length) {
                    const code = text.charCodeAt(end);

                    if (code < 0x20 || code > 0x3f) break;

                    end++;
                }

                if (end < text.length) {
                    const code = text.charCodeAt(end);

                    if (code >= 0x40 && code <= 0x7e) {
                        if (text[end] === "m") {
                            sgr = text.slice(parameterStart, end);
                        }

                        end++;
                    }
                }
            } else if (["]", "P", "X", "^", "_", "\u0090", "\u0098",
                "\u009d", "\u009e", "\u009f"].includes(next)) {

                const osc = next === "]" || next === "\u009d";

                // OSC, DCS and related control strings are inert.
                // In particular, embedded SGR sequences do not affect color.
                while (end < text.length) {
                    if (text[end] === "\u009c" || (osc && text[end] === "\x07")) {
                        end++;
                        break;
                    }

                    if (text[end] === "\x1b" && text[end + 1] === "\\") {
                        end += 2;
                        break;
                    }

                    end++;
                }
            } else if (escaped) {
                end = start + 1;

                while (end < text.length) {
                    const code = text.charCodeAt(end);

                    if (code < 0x20 || code > 0x2f) break;

                    end++;
                }

                if (end < text.length) {
                    const code = text.charCodeAt(end);

                    if (code >= 0x30 && code <= 0x7e) end++;
                }
            }

            end = Math.min(text.length, Math.max(start + 1, end));

            append(text.slice(start, end), "ansi-control");

            if (sgr !== null) foreground = applySgr(sgr, foreground);

            cursor = end;

            if (tokens.length > MAX_TOKENS) return null;
        }

        if (tokens.length > MAX_TOKENS) return null;

        return { tokens, foreground };
    }

    const api = Object.freeze({ tokenizeAnsi, applySgr, MAX_TOKENS });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AnsiHighlight = api;
})();