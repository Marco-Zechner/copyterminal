(() => {
    const commonJS = typeof module !== "undefined" && module.exports;
    const protocol = commonJS ? require("../agent/protocol") : window.AgentProtocol;

    const DEBOUNCE_MS = 180;

    function normalizeStructuralLine(line) {
        let value = line.trim();

        if (value.startsWith("\\")) value = value.slice(1);
        if (value.endsWith("\\")) value = value.slice(0, -1).trimEnd();

        return value;
    }

    function quoteCharacter(char) {
        if (char === "'" || char === "‘" || char === "’") return "'";
        if (char === '"' || char === "“" || char === "”") return '"';

        return null;
    }

    // Track common PowerShell lexical contexts without performing
    // syntax validation or executing PowerShell.
    function scanPowerShellLine(line, state) {
        if (state.hereString) {
            if (line.startsWith(state.hereString + "@")) {
                state.hereString = null;
            }

            return;
        }

        for (let index = 0; index < line.length; index++) {
            const char = line[index];
            const next = line[index + 1];

            if (state.blockComment) {
                if (char === "#" && next === ">") {
                    state.blockComment = false;
                    index++;
                }

                continue;
            }

            if (state.quote) {
                if (state.quote === '"' && char === "`") {
                    index++;
                    continue;
                }

                if (quoteCharacter(char) === state.quote) {
                    if (quoteCharacter(next) === state.quote) {
                        index++;
                    } else {
                        state.quote = null;
                    }
                }

                continue;
            }

            if (char === "`") {
                index++;
                continue;
            }

            if (char === "#") break;

            if (char === "<" && next === "#") {
                state.blockComment = true;
                index++;
                continue;
            }

            if (char === "@" && (next === "'" || next === '"')
                && !line.slice(index + 2).trim()) {
                state.hereString = next;
                return;
            }

            const quote = quoteCharacter(char);

            if (quote) state.quote = quote;
        }
    }

    function scanBashLine(line, state) {
        if (state.heredocs.length) {
            const document = state.heredocs[0];
            const candidate = document.stripTabs ? line.replace(/^\t+/, "") : line;

            if (candidate === document.delimiter) state.heredocs.shift();

            return;
        }

        for (let index = 0; index < line.length; index++) {
            const char = line[index];
            const next = line[index + 1];

            if (state.quote) {
                if (state.quote !== "'" && char === "\\") {
                    index++;
                    continue;
                }

                if (char === (state.quote === "$'" ? "'" : state.quote)) {
                    state.quote = null;
                }

                continue;
            }

            if (char === "\\") {
                index++;
                continue;
            }

            if (char === "#" && (index === 0 || /[ \t;|&()<>]/.test(line[index - 1]))) {
                break;
            }

            if (char === "$" && next === "'") {
                state.quote = "$'";
                index++;
                continue;
            }

            if (char === "'" || char === '"' || char === "`") {
                state.quote = char;
                continue;
            }

            if (char === "<" && next === "<") {
                if (line[index + 2] === "<") {
                    // A here-string is not a heredoc.
                    index += 2;
                    continue;
                }

                // Recognize common literal heredoc delimiters. Quoted and
                // backslash-prefixed forms undergo simple quote removal.
                const match = /^(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|(\\?[A-Za-z_][A-Za-z0-9_]*))(?=[ \t;|&()<>]|$)/
                    .exec(line.slice(index + 2));

                if (match) {
                    const delimiter = match[2] ?? match[3] ?? match[4].replace(/^\\/, "");

                    state.heredocs.push({ delimiter, stripTabs: match[1] === "-" });
                    index += 1 + match[0].length;
                }
            }
        }
    }

    function detect(source, language) {
        if (language !== "bash" && language !== "powershell") return null;
        if (typeof source !== "string" || !source.length) return null;

        // Most normal Shell documents do not contain protocol tokens.
        if (!source.includes(protocol.INVOCATION_PREFIX)
            && !source.includes(protocol.START_MARKER)
            && !source.includes(protocol.END_MARKER)) {
            return null;
        }

        const state = {
            blockComment: false,
            hereString: null,
            quote: null,
            heredocs: []
        };

        const scanLine = language === "bash" ? scanBashLine : scanPowerShellLine;

        let start = false;
        let end = false;
        let invalidated = false;
        let invocations = 0;

        for (const line of source.split(/\r\n|\r|\n/)) {

            if (state.blockComment || state.hereString || state.quote || state.heredocs.length) {
                scanLine(line, state);
                continue;
            }

            const value = normalizeStructuralLine(line);

            if (value === protocol.START_MARKER) {
                start = true;
            } else if (value === protocol.END_MARKER) {
                end = true;
            } else if (value === protocol.INVALID_MARKER) {
                invalidated = true;
            } else if (value.startsWith(protocol.INVOCATION_PREFIX)
                && /^[a-z][a-z0-9-]*(?:[ \t]|$)/i.test(
                    value.slice(protocol.INVOCATION_PREFIX.length)
                )) {
                invocations++;
            } else {
                scanLine(line, state);
            }

            if (start && end) {
                return {
                    reason: "boundaries",
                    message: "Agent batch boundaries detected."
                };
            }

            if ((start || end) && invocations > 0) {
                return {
                    reason: "boundary-and-invocation",
                    message: "Agent batch marker and tool invocation detected."
                };
            }

            if (invalidated && (start || end || invocations > 0)) {
                return {
                    reason: "invalidated-batch",
                    message: "Invalidated Agent batch structure detected."
                };
            }

            if (invocations >= 2) {
                return {
                    reason: "invocations",
                    message: "Multiple Agent tool invocations detected."
                };
            }
        }

        return null;
    }

    function create({
        getSnapshot, render, language, debounceMs = DEBOUNCE_MS,
        schedule = setTimeout, cancel = clearTimeout
    }) {
        let current = null;
        let timer = null;
        let disposed = false;

        function cancelPending() {
            if (timer !== null) {
                cancel(timer);
                timer = null;
            }
        }

        function refresh() {
            if (disposed) return;

            const next = getSnapshot();

            if (current?.mode === next.mode && current?.source === next.source) {
                return;
            }

            current = {
                mode: next.mode,
                source: next.source
            };

            cancelPending();

            // Never retain an active warning from another source
            // snapshot or another execution mode.
            render(null);

            if (current.mode !== "shell" || !current.source) return;

            const job = current;

            timer = schedule(() => {
                if (disposed || current !== job) return;

                timer = null;

                const latest = getSnapshot();

                if (latest.mode !== job.mode || latest.source !== job.source) {
                    refresh();
                    return;
                }

                render(detect(job.source, language));
            }, debounceMs);
        }

        function dispose() {
            disposed = true;
            cancelPending();
            current = null;
        }

        return Object.freeze({ refresh, dispose });
    }

    const api = Object.freeze({ detect, create, DEBOUNCE_MS });

    if (commonJS) module.exports = api;
    else window.WrongMode = api;
})();