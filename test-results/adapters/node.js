const COUNT_NAMES = Object.freeze({
    tests: "total",
    suites: "suites",
    pass: "passed",
    fail: "failed",
    cancelled: "cancelled",
    skipped: "skipped",
    todo: "pending"
});

const METRIC_PATTERN = /^(ℹ\uFE0F?\s+|#\s+)(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+(\d+(?:\.\d+)?)\s*$/u;

function createNodeAdapter({ emit }) {
    let group = null;
    let lastSignature = null;
    let tapActive = false;
    let tapEvidence = false;

    function createGroup(format, total) {
        return {
            framework: format === "tap" ? "tap" : "node",
            format,
            total
        };
    }

    function terminationFrom(context) {
        if (context?.interrupted || context?.signal === "stopped") return "interrupted";
        if (context?.signal) return "signal";
        if (Number.isInteger(context?.exitCode) && context.exitCode !== 0) return "nonzero-exit";

        return null;
    }

    function flush(context = {}) {
        if (!group) return;

        const current = group;

        group = null;

        const hasCounts = current.passed !== undefined || current.failed !== undefined;

        if (!hasCounts) return;

        const counts = [
            current.passed, current.failed, current.skipped,
            current.cancelled, current.pending
        ].filter(value => value !== undefined);

        const accounted = counts.reduce((sum, value) => sum + value, 0);

        if (!Number.isSafeInteger(accounted) || accounted > current.total) return;

        const complete = current.durationMs !== undefined
            || current.summaryEnd === true
            || accounted === current.total;

        const { summaryEnd, ...result } = current;

        result.completion = complete ? "complete" : "incomplete";
        result.termination = complete ? null : terminationFrom(context);

        const signature = JSON.stringify(result);

        if (signature !== lastSignature) {
            emit(result);
            lastSignature = signature;
        }

        if (result.format === "tap") {
            tapActive = false;
            tapEvidence = false;
        }
    }

    function line(text) {
        if (/^TAP version \d+\s*$/.test(text)) {
            flush();

            tapActive = true;
            tapEvidence = false;
            lastSignature = null;

            return;
        }

        if (/^(?:not )?ok\s+\d+\b/.test(text) || /^1\.\.\d+\s*$/.test(text)) {
            flush();

            if (tapActive) tapEvidence = true;

            lastSignature = null;

            return;
        }

        if (/^[✔✖﹣↷]\s/u.test(text)) {
            flush();

            lastSignature = null;

            return;
        }

        const metric = METRIC_PATTERN.exec(text);

        if (metric) {
            const format = metric[1].startsWith("#") ? "tap" : "spec";
            const name = metric[2];
            const value = Number(metric[3]);

            if (name === "tests") {
                flush();

                if (Number.isSafeInteger(value) && value >= 0) {
                    group = createGroup(format, value);
                }

                return;
            }

            if (!group || group.format !== format) return;

            if (name === "duration_ms") {
                if (Number.isFinite(value) && value >= 0) {
                    group.durationMs = value;
                }

                flush();

                return;
            }

            if (Number.isSafeInteger(value) && value >= 0) {
                group[COUNT_NAMES[name]] = value;
            }

            return;
        }

        if (group?.format === "tap" && /^#\s+(?:ok|fail)\s*$/.test(text)) {
            group.summaryEnd = true;
            flush();
            return;
        }

        if (text.trim()) {
            flush();
        }
    }

    function finish(context = {}) {
        flush(context);

        if (tapActive && tapEvidence) {
            emit({
                framework: "tap",
                format: "tap",
                completion: "incomplete",
                termination: terminationFrom(context)
            });
        }
    }

    return Object.freeze({ line, finish });
}

module.exports = { createNodeAdapter };