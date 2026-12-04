(() => {
    const { INVOCATION_PREFIX } = typeof module !== "undefined" && module.exports
        ? require("../agent/protocol")
        : window.AgentProtocol;

    const { projectSources } = typeof module !== "undefined" && module.exports
        ? require("./highlight-projection")
        : window.HighlightProjection;

    function formatArgValue(value) {
        const text = String(value);

        if (/[\r\n]/.test(text)) throw new Error("Tool arguments must stay on one line.");

        if (text !== "" && !/[\s"'`]/.test(text)) return text;

        return '"' + text.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
    }

    function formatArgs(args = {}) {
        return Object.entries(args)
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => `${key}=${formatArgValue(value)}`)
            .join(" ");
    }

    function getCodeFence(content, language = "", eol = "\n") {
        const value = String(content ?? "");
        let length = 3;

        for (const line of value.split(/\r\n|\r|\n/)) {
            const ticks = line.match(/^[ \t]*\\?(`{3,})/)?.[1];

            if (ticks) length = Math.max(length, ticks.length + 1);
        }

        const fence = "`".repeat(length);

        // Avoid merging a literal final CR with an added LF.
        const ending = value.endsWith("\r") && eol === "\n" ? "\r" : eol;

        return fence + language + eol + value + ending + fence;
    }

    function encodeTransport(text) {
        return text.replace(/(\r\n|\r|\n)/g, "\\$1") + "\\";
    }

    function serializeToolModule(module, original, source) {
        if (module.type === "text" || module.type === "unknown") return module.value ?? "";

        const escaped = original.transportEscaped === true;
        const encode = text => escaped ? encodeTransport(text) : text;

        if (module.type === "verify-root" || module.type === "switch-root") {
            const directory = module.args?.path;

            if (typeof directory !== "string" || !directory.trim()
                || /["\r\n\0]/.test(directory)) {
                throw new Error(
                    `${INVOCATION_PREFIX}${module.type} requires one non-empty directory path without quotation marks or line breaks.`
                );
            }

            const raw = source.slice(original.sourceStart, original.sourceEnd);

            if (directory === original.args?.path) return raw;

            const previous = `"${original.args?.path ?? ""}"`;
            const position = raw.indexOf(previous);

            if (position < 0 || raw.indexOf(previous, position + previous.length) !== -1) {
                throw new Error("Cannot locate the original root path. Return to Raw and reparse.");
            }

            // Root paths have literal backslashes, unlike ordinary
            // key/value arguments. Replace only the positional argument.
            // Retain original indentation, casing and transport suffixes.
            return raw.slice(0, position) + `"${directory}"`
                + raw.slice(position + previous.length);
        }

        if (module.type === "allowed-roots") {
            if (Object.keys(module.args ?? {}).length) {
                throw new Error(`${INVOCATION_PREFIX}allowed-roots accepts no arguments.`);
            }

            return source.slice(original.sourceStart, original.sourceEnd);
        }

        if (module.type === "exec") {
            const value = module.value ?? "";

            if (/[\r\n]/.test(value)) {
                throw new Error(`${INVOCATION_PREFIX}exec must stay on one line. Use pwsh for multiline scripts on Windows or bash on Linux.`);
            }

            // Retain the original invocation spelling, indentation,
            // separating whitespace and escaped transport suffix.
            const raw = source.slice(original.sourceStart, original.sourceEnd);
            const commandEnd = raw.length - (escaped ? 1 : 0);
            const commandStart = commandEnd - original.value.length;

            return raw.slice(0, commandStart) + value + raw.slice(commandEnd);
        }

        if (module.type === "git" || module.type === "echo") {
            const value = module.value || "";

            if (/[\r\n]/.test(value)) {
                throw new Error(`${INVOCATION_PREFIX}${module.type} must stay on one line.`);
            }

            return encode(`${INVOCATION_PREFIX}${module.type}${value ? ` ${value}` : ""}`);
        }

        const raw = source.slice(original.sourceStart, original.sourceEnd);
        const firstEnding = raw.match(/\r\n|\r|\n/);
        const newline = firstEnding?.index ?? -1;
        const eol = firstEnding?.[0] ?? "\n";

        const sameArgs = JSON.stringify(module.args) === JSON.stringify(original.args);
        const args = sameArgs ? "" : formatArgs(module.args);

        const header = sameArgs
            ? (newline < 0 ? raw : raw.slice(0, newline))
            : encode(`${INVOCATION_PREFIX}${module.type}${args ? ` ${args}` : ""}`);

        if (newline < 0) return header;

        const hasExpectedRange = item =>
            item.args?.expectedRange === true || item.args?.expectedRange === "true";

        const samePayload = ["value", "oldContent", "newContent", "expectedContent"]
            .every(key => module[key] === original[key]) &&
            hasExpectedRange(module) === hasExpectedRange(original);

        if (samePayload) return header + raw.slice(newline);

        let payload;

        if (module.type === "replace") {
            payload = [
                getCodeFence(module.oldContent, "", eol),
                getCodeFence(module.newContent, "", eol)
            ].join(eol);
        } else if (module.type === "overwrite-lines" && hasExpectedRange(module)) {
            payload = [
                getCodeFence(module.expectedContent, "", eol),
                getCodeFence(module.value, "", eol)
            ].join(eol);
        } else {
            const language = module.type === "pwsh" ? "powershell" : module.type === "bash" ? "bash" : module.type === "patch" ? "diff" : "";

            payload = getCodeFence(module.value, language, eol);
        }

        return header + eol + encode(payload);
    }

    function applyChanges(originalParts, changes) {
        const parts = { ...originalParts };
        const { source, regions } = projectSources(parts);

        const ranges = Object.entries(regions).map(([key, region]) => ({
            key,
            start: region.sourceStart,
            end: region.sourceEnd
        }));

        const edits = changes.map(({ original, updated }) => {
            let start = original.sourceStart, end = original.sourceEnd;

            if (!Number.isInteger(start) || !Number.isInteger(end)) {
                throw new Error("Missing source range. Return to Raw and reparse.");
            }

            let old = source.slice(start, end);
            let value = serializeToolModule(updated, original, source);

            while (old.length && value.length && old[0] === value[0]) {
                start++;
                old = old.slice(1);
                value = value.slice(1);
            }

            while (old.length && value.length && old.at(-1) === value.at(-1)) {
                end--;
                old = old.slice(0, -1);
                value = value.slice(0, -1);
            }

            return { start, end, value };
        }).sort((a, b) => b.start - a.start);

        let expectedSource = source;

        for (const { start, end, value } of edits) {
            const candidates = ranges.filter(range => start >= range.start && end <= range.end);
            const range = candidates.find(range => range.key === "raw") ||
                candidates.find(range => range.end > range.start) || candidates[0];

            if (!range) {
                throw new Error("This edit spans multiple input editors. Make that change in Raw view instead.");
            }

            parts[range.key] = parts[range.key].slice(0, start - range.start) +
                value + parts[range.key].slice(end - range.start);

            expectedSource = expectedSource.slice(0, start) +
                value + expectedSource.slice(end);
        }

        // A rendered edit must never accidentally create or remove a
        // virtual separator and thereby change other source characters.
        if (projectSources(parts).source !== expectedSource) {
            throw new Error("This edit changes an input region boundary. Make that change in Raw view instead.");
        }

        return parts;
    }

    function projectModuleRanges(originalParts, modules, changes, effectiveSource) {
        const { source } = projectSources(originalParts);
        const replacements = new Map(changes.map(change => [change.original, change.updated]));

        const ranges = [];
        const chunks = [];
        let originalCursor = 0;
        let effectiveCursor = 0;

        for (let index = 0; index < modules.length; index++) {
            const original = modules[index];

            if (!original || !Number.isSafeInteger(original.sourceStart)
                || !Number.isSafeInteger(original.sourceEnd)
                || original.sourceStart < originalCursor
                || original.sourceEnd < original.sourceStart
                || original.sourceEnd > source.length) {
                return null;
            }

            // Preserve gaps between parsed modules exactly, including
            // physical line endings and virtual region separators.
            const gap = source.slice(originalCursor, original.sourceStart);

            chunks.push(gap);
            effectiveCursor += gap.length;

            const value = replacements.has(original)
                ? serializeToolModule(replacements.get(original), original, source)
                : source.slice(original.sourceStart, original.sourceEnd);

            ranges.push({
                index,
                type: original.type,
                start: effectiveCursor,
                end: effectiveCursor + value.length
            });

            chunks.push(value);
            effectiveCursor += value.length;
            originalCursor = original.sourceEnd;
        }

        chunks.push(source.slice(originalCursor));

        // Never attach diagnostic information to a guessed source map.
        // The reconstructed document must match the validated source.
        if (chunks.join("") !== effectiveSource) return null;

        return ranges;
    }

    const api = { applyChanges, projectModuleRanges };

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentSource = api;
})();
