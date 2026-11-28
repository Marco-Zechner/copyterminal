const {
    parseCount, parseDuration, createSummaryEmitter
} = require("./summary-utils");

function createMavenAdapter({ emit }) {
    const publisher = createSummaryEmitter(emit);

    let aggregatePending = false;

    function line(text) {
        const source = text.trim();

        if (/^\[INFO\]\s+---\s+.*(?:surefire|failsafe).*---\s*$/.test(source)) {
            aggregatePending = false;
            publisher.boundary();
            return;
        }

        if (/^\[INFO\]\s+Results:\s*$/.test(source)) {
            aggregatePending = true;
            return;
        }

        if (/^\[INFO\]\s+BUILD\s+(?:SUCCESS|FAILURE)/.test(source)) {
            aggregatePending = false;
            return;
        }

        if (!aggregatePending) return;

        const match = /^\[(?:INFO|ERROR|WARNING)\]\s+Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)\s*$/.exec(source);

        if (!match) return;

        aggregatePending = false;

        const [total, failed, errors, skipped] = match.slice(1).map(parseCount);

        if ([total, failed, errors, skipped].includes(null)) return;

        const passed = total - failed - errors - skipped;

        if (passed < 0) return;

        publisher.publish({
            framework: "maven",
            format: "surefire",
            completion: "complete",
            total, passed, failed, errors, skipped
        });
    }

    return Object.freeze({ line });
}

function createGradleAdapter({ emit }) {
    const publisher = createSummaryEmitter(emit);

    let testTask = false;

    function line(text) {
        const source = text.trim();
        const task = /^> Task\s+(:\S+)(?:\s+.*)?$/.exec(source);

        if (task) {
            const taskName = task[1].split(":").at(-1);

            testTask = /test/i.test(taskName)
                && !/^(?:compile|process|classes|jacoco)/i.test(taskName);

            if (testTask) publisher.boundary();

            return;
        }

        if (/^BUILD\s+(?:SUCCESSFUL|FAILED)\b/.test(source)) {
            testTask = false;
            return;
        }

        if (!testTask) return;

        const match = /^(\d+)\s+tests?\s+completed((?:,\s*\d+\s+(?:failed|skipped))*)$/.exec(source);

        if (!match) return;

        const total = parseCount(match[1]);
        const metrics = {};

        for (const metric of match[2].matchAll(/,\s*(\d+)\s+(failed|skipped)/g)) {
            const count = parseCount(metric[1]);

            if (count === null || Object.hasOwn(metrics, metric[2])) return;

            metrics[metric[2]] = count;
        }

        if (total === null) return;

        const failed = metrics.failed ?? 0;
        const skipped = metrics.skipped ?? 0;
        const passed = total - failed - skipped;

        if (passed < 0) return;

        publisher.publish({
            framework: "gradle",
            format: "console",
            completion: "complete",
            total, passed, failed, skipped
        });
    }

    return Object.freeze({ line });
}

function createDotnetAdapter({ emit }) {
    const publisher = createSummaryEmitter(emit);

    function line(text) {
        const source = text.trim();

        if (/^Test run for\s+.+/.test(source)
            || /^Starting test execution, please wait/.test(source)) {
            publisher.boundary();
            return;
        }

        const match = /^(Passed|Failed|Skipped)!\s*-\s*Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)(?:,\s*Duration:\s*(.*?))?(?:\s+-\s+.+)?$/.exec(source);

        if (!match) return;

        const [failed, passed, skipped, total] = match.slice(2, 6).map(parseCount);

        if ([failed, passed, skipped, total].includes(null)) return;
        if (failed + passed + skipped !== total) return;
        if (match[1] === "Passed" && failed > 0) return;
        if (match[1] === "Failed" && failed === 0) return;

        publisher.publish({
            framework: "dotnet",
            format: "vstest",
            completion: "complete",
            total, passed, failed, skipped,
            durationMs: parseDuration(match[6] ?? "")
        });
    }

    return Object.freeze({ line });
}

module.exports = {
    createMavenAdapter, createGradleAdapter, createDotnetAdapter
};