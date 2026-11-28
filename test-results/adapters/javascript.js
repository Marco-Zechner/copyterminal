const {
    parseCount, parseDuration, terminationFrom, createSummaryEmitter
} = require("./summary-utils");

const STATUS_NAMES = Object.freeze({
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    todo: "pending",
    pending: "pending",
    cancelled: "cancelled"
});

function parseCounts(text, framework) {
    let source = text.trim();
    let total = null;

    if (framework === "jest") {
        const match = /(?:^|,\s*)(\d+)\s+total$/.exec(source);

        if (!match) return null;

        total = parseCount(match[1]);
        source = source.slice(0, match.index).trim();
    } else {
        const match = /\s*\((\d+)\)$/.exec(source);

        if (!match) return null;

        total = parseCount(match[1]);
        source = source.slice(0, match.index).trim();
    }

    if (total === null) return null;

    const parts = source ? source.split(framework === "jest" ? "," : "|") : [];
    const counts = {};

    for (const part of parts) {
        const match = /^\s*(\d+)\s+([a-z]+)\s*$/i.exec(part);

        if (!match) return null;

        const field = STATUS_NAMES[match[2].toLowerCase()];
        const count = parseCount(match[1]);

        if (!field || count === null || Object.hasOwn(counts, field)) return null;

        counts[field] = count;
    }

    const accounted = Object.values(counts).reduce((sum, count) => sum + count, 0);

    if (!Number.isSafeInteger(accounted) || accounted > total) return null;

    // An exhaustive breakdown allows absent outcome counts to be derived.
    // Other fields remain unknown unless explicitly reported.
    if (accounted === total) {
        counts.passed ??= 0;
        counts.failed ??= 0;
    }

    return { total, ...counts, complete: accounted === total };
}

function createJavaScriptAdapter({ emit }) {
    const publisher = createSummaryEmitter(emit);
    let group = null;

    function flush(context = {}) {
        if (!group) return;

        const current = group;
        group = null;

        if (!current.tests) return;

        const { complete, ...counts } = current.tests;

        publisher.publish({
            framework: current.framework,
            format: "console",
            ...counts,
            suites: current.suites,
            durationMs: current.durationMs,
            completion: complete ? "complete" : "incomplete",
            termination: complete ? null : terminationFrom(context)
        });
    }

    function line(text) {
        const source = text.trim();

        if (/^(?:PASS|FAIL)\s+\S/.test(source)
            || /^RUN\s+v?\d+\.\d+/.test(source)) {
            flush();
            publisher.boundary();
            return;
        }

        let match = /^Test Suites:\s*(.+)$/.exec(source);
        let framework = "jest";

        if (!match) {
            match = /^Test Files\s+(.+)$/.exec(source);
            framework = "vitest";
        }

        if (match) {
            flush();

            const suites = parseCounts(match[1], framework);

            if (suites) {
                group = {
                    framework,
                    suites: suites.total,
                    tests: null,
                    durationMs: null
                };
            }

            return;
        }

        if (!group) return;

        match = group.framework === "jest"
            ? /^Tests:\s*(.+)$/.exec(source)
            : /^Tests\s+(.+)$/.exec(source);

        if (match) {
            group.tests = parseCounts(match[1], group.framework);
            return;
        }

        match = group.framework === "jest"
            ? /^Time:\s*(\d+(?:\.\d+)?\s*(?:ms|s|m|h))\b/.exec(source)
            : /^Duration\s+(\d+(?:\.\d+)?\s*(?:ms|s|m|h))\b/.exec(source);

        if (match) {
            group.durationMs = parseDuration(match[1]);
            flush();
            return;
        }

        if (group.framework === "jest" && /^Ran all test suites\b/.test(source)) {
            flush();
        }
    }

    return Object.freeze({ line, finish: flush });
}

module.exports = { createJavaScriptAdapter };