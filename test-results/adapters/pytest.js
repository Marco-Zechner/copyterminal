const {
    parseCount, parseDuration, createSummaryEmitter
} = require("./summary-utils");

const FIELD_NAMES = Object.freeze({
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    error: "errors",
    errors: "errors"
});

const OTHER_NAMES = Object.freeze({
    xfailed: "xfailed",
    xpassed: "xpassed",
    warning: "warnings",
    warnings: "warnings",
    deselected: "deselected",
    rerun: "reruns",
    reruns: "reruns"
});

function createPytestAdapter({ emit }) {
    const publisher = createSummaryEmitter(emit);

    let evidence = false;
    let interrupted = false;

    function line(text) {
        const source = text.trim();

        if (/^=+\s*test session starts\s*=+$/i.test(source)
            || /^collected \d+ items?\b/.test(source)) {
            evidence = true;
            interrupted = false;
            publisher.boundary();
            return;
        }

        if (/^[.FE sxX]+\s+\[\s*\d+%\]$/.test(source)
            || /^\S.*\s+[.FEsxX]+\s+\[\s*\d+%\]$/.test(source)) {
            evidence = true;
            return;
        }

        if (/^!+\s*Interrupted:/.test(source)
            || /^!+\s*KeyboardInterrupt/.test(source)) {
            evidence = true;
            interrupted = true;
            return;
        }

        const decorated = /^={3,}\s*(.*?)\s*={3,}$/.exec(source);

        if (!decorated && !evidence) return;

        const summary = decorated ? decorated[1] : source;
        const match = /^(.*?)\s+in\s+(\d+(?:\.\d+)?\s*s)(?:\s+\([^)]*\))?$/.exec(summary);

        if (!match) return;

        const counts = {};
        const otherCounts = {};
        const durationMs = parseDuration(match[2]);

        if (match[1] === "no tests ran") {
            counts.passed = 0;
            counts.failed = 0;
        } else {
            for (const part of match[1].split(",")) {
                const metric = /^\s*(\d+)\s+([a-z]+)\s*$/i.exec(part);

                if (!metric) return;

                const name = metric[2].toLowerCase();
                const count = parseCount(metric[1]);

                if (count === null) return;

                const field = FIELD_NAMES[name];
                const other = OTHER_NAMES[name];

                if (field && !Object.hasOwn(counts, field)) {
                    counts[field] = count;
                } else if (other && !Object.hasOwn(otherCounts, other)) {
                    otherCounts[other] = count;
                } else {
                    return;
                }
            }

            const testOutcomes = Object.keys(counts).length
                + Number(Object.hasOwn(otherCounts, "xfailed"))
                + Number(Object.hasOwn(otherCounts, "xpassed"));

            if (!testOutcomes) return;
        }

        if (!interrupted) {
            counts.passed ??= 0;
            counts.failed ??= 0;
        }

        // Collection and teardown errors are not necessarily distinct tests.
        const total = (counts.errors ?? 0) > 0 || interrupted
            ? null
            : (counts.passed ?? 0) + (counts.failed ?? 0) + (counts.skipped ?? 0)
                + (otherCounts.xfailed ?? 0) + (otherCounts.xpassed ?? 0);

        publisher.publish({
            framework: "pytest",
            format: "console",
            ...counts,
            otherCounts,
            total,
            durationMs,
            completion: interrupted ? "incomplete" : "complete",
            termination: interrupted ? "interrupted" : null
        });

        evidence = true;
    }

    return Object.freeze({ line });
}

module.exports = { createPytestAdapter };