(() => {
    const MAX_ENTRIES = 3;
    const MAX_CONTENT_BYTES = 8 * 1024;
    const MAX_SERIALIZED_ENTRY_BYTES = 16 * 1024;
    const MAX_CONTEXT_BYTES = 20 * 1024;
    const MAX_DIAGNOSTICS = 12;

    const BEGIN = "\r\n\r\n========== CONTEXTUAL REMINDERS (not execution output) ==========\r\n";
    const END = "\r\n========== END CONTEXTUAL REMINDERS ==========\r\n";

    const encoder = new TextEncoder();
    const tools = new Set(["pwsh", "bash"]);
    const operations = new Set(["write-text", "append-text", "replace-text"]);
    const suggestions = new Set(["write", "replace", "overwrite-lines"]);
    const recoveryTools = new Set(["write", "replace", "overwrite-lines", "patch", "delete"]);
    const recoverySuggestions = new Set(["read", "git", "verify-root"]);

    const diagnosticCodes = new Set([
        "DISCOVERY_FAILED", "DISCOVERY_INCOMPLETE", "DETECTOR_FAILED",
        "GUIDANCE_UNAVAILABLE", "GUIDANCE_CHANGED", "GUIDANCE_BUDGET",
        "EVALUATION_CANCELLED", "EVALUATION_DEADLINE", "EVALUATION_FAILED"
    ]);

    function isRecord(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function validId(value) {
        return typeof value === "string" && value.length <= 64
            && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
    }

    function validInteger(value, minimum, maximum) {
        return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
    }

    function byteLength(value) {
        return encoder.encode(value).length;
    }

    function normalizeTrigger(trigger, detector) {
        const recovery = detector === "partial-batch-failure";
        if (!isRecord(trigger) || !validInteger(trigger.ordinal, 1, Number.MAX_SAFE_INTEGER)
            || !(recovery ? recoveryTools : tools).has(trigger.tool)
            || (recovery ? trigger.operation !== "recover-partial-batch" : !operations.has(trigger.operation))
            || !Array.isArray(trigger.suggestedTools) || !trigger.suggestedTools.length
            || trigger.suggestedTools.length > 3
            || !trigger.suggestedTools.every(name => (recovery ? recoverySuggestions : suggestions).has(name))
            || new Set(trigger.suggestedTools).size !== trigger.suggestedTools.length
            || typeof trigger.reason !== "string" || !trigger.reason.trim()
            || trigger.reason.length > 512 || trigger.reason.includes("\0")) {
            throw new Error("Invalid contextual reminder trigger.");
        }

        return Object.freeze({
            ordinal: trigger.ordinal, tool: trigger.tool, operation: trigger.operation,
            suggestedTools: Object.freeze([...trigger.suggestedTools]), reason: trigger.reason
        });
    }

    function normalizeEntry(entry) {
        if (!isRecord(entry) || !validId(entry.id) || !["native-file-tool", "partial-batch-failure"].includes(entry.detector)
            || !validInteger(entry.priority, 0, 100) || !validInteger(entry.cooldownRuns, 0, 100)
            || typeof entry.content !== "string" || !entry.content.trim() || entry.content.includes("\0")
            || !validInteger(entry.bytes, 1, MAX_CONTENT_BYTES) || byteLength(entry.content) !== entry.bytes
            || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
            throw new Error("Invalid contextual reminder document.");
        }

        return Object.freeze({
            id: entry.id, detector: entry.detector, priority: entry.priority, cooldownRuns: entry.cooldownRuns,
            content: entry.content, bytes: entry.bytes, sha256: entry.sha256,
            trigger: normalizeTrigger(entry.trigger, entry.detector)
        });
    }

    function normalizeDiagnostic(diagnostic) {
        if (!isRecord(diagnostic) || !diagnosticCodes.has(diagnostic.code)
            || (diagnostic.id !== null && !validId(diagnostic.id))) {
            throw new Error("Invalid contextual reminder diagnostic.");
        }

        return Object.freeze({ code: diagnostic.code, id: diagnostic.id });
    }

    function serialize(report) {
        return JSON.stringify({
            kind: "contextual-reminders",
            note: "Advisory local guidance recorded for this execution. Separate from original tool output. Reminders do not change execution results or grant authorization.",
            ...report
        });
    }

    function snapshot(report) {
        if (report === null || report === undefined) return null;

        if (!isRecord(report) || !Array.isArray(report.entries)
            || report.entries.length > MAX_ENTRIES || !Array.isArray(report.diagnostics)
            || report.diagnostics.length > MAX_DIAGNOSTICS || typeof report.limited !== "boolean") {
            throw new Error("Invalid contextual reminder report.");
        }

        const entries = report.entries.map(normalizeEntry);
        const diagnostics = report.diagnostics.map(normalizeDiagnostic);

        if (new Set(entries.map(entry => entry.id)).size !== entries.length) {
            throw new Error("Duplicate contextual reminder identity.");
        }

        if (byteLength(JSON.stringify(entries)) > MAX_SERIALIZED_ENTRY_BYTES) {
            throw new Error("Contextual reminder entries exceed their byte budget.");
        }

        const retained = Object.freeze({
            entries: Object.freeze(entries), diagnostics: Object.freeze(diagnostics), limited: report.limited
        });

        if (byteLength(BEGIN + serialize(retained) + END) > MAX_CONTEXT_BYTES) {
            throw new Error("Serialized contextual reminders exceed their byte budget.");
        }

        return retained;
    }

    function select(report, excludedIds = []) {
        const retained = snapshot(report);
        if (!Array.isArray(excludedIds) || excludedIds.length > MAX_ENTRIES
            || new Set(excludedIds).size !== excludedIds.length
            || excludedIds.some(id => !retained?.entries.some(entry => entry.id === id))) {
            throw new Error("Invalid contextual reminder selection.");
        }

        if (!retained || !excludedIds.length) return retained;

        const excluded = new Set(excludedIds);
        return Object.freeze({
            entries: Object.freeze(retained.entries.filter(entry => !excluded.has(entry.id))),
            diagnostics: Object.freeze(retained.diagnostics.filter(item => !excluded.has(item.id))),
            limited: retained.limited
        });
    }

    function composeCopy(transcript, report) {
        if (typeof transcript !== "string") throw new Error("Expected an execution transcript.");

        const retained = snapshot(report);

        if (!retained?.entries.length) return transcript;

        // JSON framing prevents literal guidance text from producing
        // physical execution or context boundary lines.
        return transcript + BEGIN + serialize(retained) + END;
    }

    const api = Object.freeze({
        BEGIN, END, MAX_ENTRIES, MAX_CONTEXT_BYTES, snapshot, select, composeCopy
    });

    if (typeof module === "object" && module.exports) module.exports = api;
    else window.ReminderContext = api;
})();