const COUNT_FIELDS = Object.freeze([
    "passed", "failed", "skipped", "cancelled", "pending",
    "errors", "total", "suites"
]);

function normalizeCount(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeResult(input) {
    const result = {
        framework: String(input.framework),
        format: String(input.format),
        completion: input.completion === "complete" ? "complete" : "incomplete"
    };

    for (const field of COUNT_FIELDS) {
        result[field] = normalizeCount(input[field]);
    }

    result.durationMs = Number.isFinite(input.durationMs) && input.durationMs >= 0
        ? input.durationMs : null;

    result.termination = input.termination ?? null;

    if (input.otherCounts && typeof input.otherCounts === "object") {
        const entries = Object.entries(input.otherCounts)
            .filter(([name, value]) => name.length <= 64 && normalizeCount(value) !== null);

        if (entries.length) {
            result.otherCounts = Object.freeze(Object.fromEntries(entries));
        }
    }

    if ((result.failed ?? 0) > 0 || (result.errors ?? 0) > 0) {
        result.outcome = "failed";
    } else if (result.completion === "complete" && result.failed === 0
        && (result.errors === null || result.errors === 0)
        && (result.cancelled === null || result.cancelled === 0)
        && result.total !== null && result.total > 0
        && result.passed !== null && result.passed > 0) {
        result.outcome = "passed";
    } else {
        result.outcome = "unknown";
    }

    return Object.freeze(result);
}

module.exports = { COUNT_FIELDS, normalizeResult };