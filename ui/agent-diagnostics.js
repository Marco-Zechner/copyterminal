(() => {
    function formatParseError(result, source, action) {
        const lines = String(source ?? "").split(/\r\n|\r|\n/);
        const line = Math.max(1, Math.min(lines.length, Number(result.line) || 1));
        const column = Math.max(1, Number(result.column) || 1);
        const first = Math.max(1, line - 2);
        const last = Math.min(lines.length, line + 2);
        const width = String(last).length;

        const invalidated = result.code === "AGENT_INVALIDATED";

        const output = [
            invalidated
                ? "========== AGENT BATCH INVALIDATED =========="
                : "========== AGENT SYNTAX ERROR ==========",
            `Action: ${action}`,
            `Location: line ${line}, column ${column}`,
            `Error: ${result.error || "Invalid Agent input."}`,
            "",
            "Source context:"
        ];

        for (let i = first; i <= last; i++) {
            const marker = i === line ? ">" : " ";
            const number = String(i).padStart(width);

            output.push(`${marker} ${number} | ${lines[i - 1]}`);

            if (i === line) {
                const prefix = Array.from(lines[i - 1])
                    .slice(0, column - 1)
                    .map(char => char === "\t" ? "\t" : " ")
                    .join("");

                output.push(`  ${" ".repeat(width)} | ${prefix}^`);
            }
        }

        output.push(
            "",
            "No tools executed.",
            invalidated
                ? "Review the complete batch and remove the invalidation marker only when it is safe to execute."
                : "Correct the syntax and try again.",
            invalidated
                ? "========== END INVALIDATION =========="
                : "========== END SYNTAX ERROR ==========",
            ""
        );

        return output.join("\r\n");
    }

    const api = { formatParseError };

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentDiagnostics = api;
})();