(() => {
    function formatArgValue(value) {
        const text = String(value);
        if (/[\r\n]/.test(text)) throw new Error("Tool arguments must stay on one line.");
        if (!/[\s"']/.test(text) && text !== "") return text;
        if (!text.includes('"')) return `"${text}"`;
        if (!text.includes("'")) return `'${text}'`;
        throw new Error("This argument contains both quote types; edit it in Raw view.");
    }

    function formatArgs(args = {}) {
        return Object.entries(args).filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => `${key}=${formatArgValue(value)}`).join(" ");
    }

    function getCodeFence(content, language = "") {
        const value = String(content ?? "");
        if (/^[ \t]*```[ \t]*$/m.test(value) || /^@agent-(?:start|end)[ \t]*$/m.test(value)) {
            throw new Error("The payload contains a reserved fence or marker line.");
        }
        return "```" + language + "\n" + value + "\n```";
    }

    function serializeToolModule(module, original, source) {
        if (module.type === "text" || module.type === "unknown") return module.value ?? "";
        if (module.type === "git" || module.type === "echo") {
            const value = module.value || "";
            if (/[\r\n]/.test(value)) throw new Error(`:${module.type} must stay on one line.`);
            return `:${module.type}${value ? ` ${value}` : ""}`;
        }
        const raw = source.slice(original.sourceStart, original.sourceEnd);
        const newline = raw.search(/\r\n|\r|\n/);
        const sameArgs = JSON.stringify(module.args) === JSON.stringify(original.args);
        const args = sameArgs ? "" : formatArgs(module.args);
        const header = sameArgs ? (newline < 0 ? raw : raw.slice(0, newline)) : `:${module.type}${args ? ` ${args}` : ""}`;
        if (newline < 0) return header;
        const hasExpectedRange = item =>
            item.args?.expectedRange === true || item.args?.expectedRange === "true";

        const samePayload = ["value", "oldContent", "newContent", "expectedContent"].every(key => module[key] === original[key]) &&
            hasExpectedRange(module) === hasExpectedRange(original);

        if (samePayload) return header + raw.slice(newline);

        if (module.type === "replace") {
            return `${header}\n${getCodeFence(module.oldContent)}\n${getCodeFence(module.newContent)}`;
        }

        if (module.type === "overwrite-lines" && hasExpectedRange(module)) {
            return `${header}\n${getCodeFence(module.expectedContent)}\n${getCodeFence(module.value)}`;
        }

        return `${header}\n${getCodeFence(module.value, module.type === "pwsh" ? "powershell" : "")}`;
    }

    function applyChanges(originalParts, changes) {
        const parts = { ...originalParts };
        const source = [parts.prefix, parts.raw, parts.suffix].join("");
        const keys = ["prefix", "raw", "suffix"];
        let offset = 0;
        const ranges = keys.map(key => {
            const start = offset;
            offset += parts[key].length;
            return { key, start, end: offset };
        });
        const edits = changes.map(({ original, updated }) => {
            let start = original.sourceStart, end = original.sourceEnd;
            if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error("Missing source range. Return to Raw and reparse.");
            let old = source.slice(start, end), value = serializeToolModule(updated, original, source);
            while (old.length && value.length && old[0] === value[0]) { start++; old = old.slice(1); value = value.slice(1); }
            while (old.length && value.length && old.at(-1) === value.at(-1)) { end--; old = old.slice(0, -1); value = value.slice(0, -1); }
            return { start, end, value };
        }).sort((a, b) => b.start - a.start);
        for (const { start, end, value } of edits) {
            // Prefer Raw when an insertion lies exactly on an editor boundary.
            const candidates = ranges.filter(range => start >= range.start && end <= range.end);
            const range = candidates.find(range => range.key === "raw") || candidates.find(range => range.end > range.start) || candidates[0];
            if (!range) throw new Error("This edit spans multiple input editors. Make that change in Raw view instead.");
            parts[range.key] = parts[range.key].slice(0, start - range.start) + value + parts[range.key].slice(end - range.start);
        }
        return parts;
    }

    const api = { applyChanges };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentSource = api;
})();
