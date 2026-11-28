const test = require("node:test");
const assert = require("node:assert/strict");

const { createTestResultDetector } = require("../test-results/detector");

const SPEC = [
    "✔ first test (0.25ms)",
    "✔ second test (0.30ms)",
    "✖ failing test (0.10ms)",
    "ℹ tests 5",
    "ℹ suites 1",
    "ℹ pass 2",
    "ℹ fail 1",
    "ℹ cancelled 0",
    "ℹ skipped 1",
    "ℹ todo 1",
    "ℹ duration_ms 34.75"
].join("\r\n");

const TAP = [
    "TAP version 13",
    "# Subtest: Example",
    "ok 1 - Example",
    "1..1",
    "# tests 1",
    "# suites 0",
    "# pass 1",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 12.5"
].join("\n");

function detect(output, context = {}) {
    const detector = createTestResultDetector();

    detector.push(output);

    return detector.finish(context).results;
}

test("Node spec summaries preserve all available counts and duration", () => {
    const results = detect(SPEC);

    assert.equal(results.length, 1);

    assert.deepEqual(results[0], {
        framework: "node",
        format: "spec",
        completion: "complete",
        passed: 2,
        failed: 1,
        skipped: 1,
        cancelled: 0,
        pending: 1,
        errors: null,
        total: 5,
        suites: 1,
        durationMs: 34.75,
        termination: null,
        outcome: "failed"
    });
});

test("Node TAP summaries are recognized independently of the spec reporter", () => {
    const [result] = detect(TAP);

    assert.equal(result.framework, "tap");
    assert.equal(result.passed, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.total, 1);
    assert.equal(result.durationMs, 12.5);
    assert.equal(result.outcome, "passed");
    assert.equal(result.completion, "complete");
});

test("Missing counts remain unknown instead of becoming fabricated zeroes", () => {
    const [result] = detect([
        "TAP version 13",
        "ok 1 - Example",
        "# tests 1",
        "# pass 1",
        "# ok"
    ].join("\n"));

    assert.equal(result.passed, 1);
    assert.equal(result.failed, null);
    assert.equal(result.skipped, null);
    assert.equal(result.suites, null);
    assert.equal(result.durationMs, null);
    assert.equal(result.completion, "complete");
    assert.equal(result.outcome, "unknown");
});

test("Every possible two-chunk boundary produces the same spec summary", () => {
    const expected = detect(SPEC);

    for (let split = 0; split <= SPEC.length; split++) {
        const detector = createTestResultDetector();

        detector.push(SPEC.slice(0, split));
        detector.push(SPEC.slice(split));

        assert.deepEqual(detector.finish().results, expected, `Boundary ${split}`);
    }
});

test("Character-by-character TAP chunks are assembled correctly", () => {
    const detector = createTestResultDetector();

    for (const character of TAP) {
        detector.push(character);
    }

    assert.deepEqual(detector.finish().results, detect(TAP));
});

test("Terminal color sequences do not interfere with recognition", () => {
    const colored = SPEC.split("\r\n")
        .map(line => `\x1b[32m${line}\x1b[0m`)
        .join("\r\n");

    assert.deepEqual(detect(colored), detect(SPEC));
});

test("Independent stdout and stderr fragments are not combined into malformed lines", () => {
    const detector = createTestResultDetector();

    detector.push("TAP version 13\n# te", "stdout");
    detector.push("Some diagnostic output\n", "stderr");
    detector.push("sts 1\n# pass 1\n# fail 0\n", "stdout");
    detector.push("# duration_ms 2\n", "stdout");

    const [result] = detector.finish().results;

    assert.equal(result.total, 1);
    assert.equal(result.passed, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.durationMs, 2);
});

test("Several test executions within the same command remain distinct", () => {
    const results = detect(`${TAP}\n${SPEC}\n${TAP}`);

    assert.equal(results.length, 3);
    assert.deepEqual(results.map(result => result.total), [1, 5, 1]);
    assert.deepEqual(results.map(result => result.outcome), ["passed", "failed", "passed"]);
});

test("Identical test summaries remain distinct when a new TAP run starts", () => {
    const results = detect(`${TAP}\n${TAP}`);

    assert.equal(results.length, 2);
    assert.deepEqual(results[0], results[1]);
});

test("A repeated summary without evidence of another run is deduplicated", () => {
    const summary = SPEC.split("\r\n").slice(3).join("\n");

    assert.equal(detect(`${summary}\n${summary}`).length, 1);
});

test("Interrupted TAP runs are represented as incomplete without fabricated counts", () => {
    const results = detect("TAP version 13\nok 1 - first test\n", {
        interrupted: true
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].completion, "incomplete");
    assert.equal(results[0].termination, "interrupted");
    assert.equal(results[0].passed, null);
    assert.equal(results[0].total, null);
    assert.equal(results[0].outcome, "unknown");
});

test("Partial summaries preserve known counts without pretending completion", () => {
    const [result] = detect("ℹ tests 10\nℹ pass 2", {
        exitCode: 1
    });

    assert.equal(result.total, 10);
    assert.equal(result.passed, 2);
    assert.equal(result.failed, null);
    assert.equal(result.completion, "incomplete");
    assert.equal(result.termination, "nonzero-exit");
});

test("An exit code alone never creates a test result", () => {
    assert.deepEqual(detect("Build successful\n", { exitCode: 0 }), []);
    assert.deepEqual(detect("Command failed\n", { exitCode: 1 }), []);
    assert.deepEqual(detect("..............X...."), []);
});

test("Ordinary console text does not create test summaries", () => {
    assert.deepEqual(detect([
        "There are 30 tests",
        "4 passed",
        "0 failed",
        "tests 30",
        "# tests 3",
        "Other unrelated output",
        "# pass 10"
    ].join("\n")), []);
});

test("Impossible summary counts are rejected", () => {
    assert.deepEqual(detect("ℹ tests 2\nℹ pass 8\nℹ fail 0\n"), []);
});

test("Oversized lines are discarded without losing subsequent valid output", () => {
    const detector = createTestResultDetector({ maxLineLength: 128 });

    detector.push("a".repeat(10000));
    detector.push(`\n${TAP}`);

    assert.deepEqual(detector.finish().results, detect(TAP));
});

test("Result retention is bounded", () => {
    const detector = createTestResultDetector({ maxResults: 2 });

    detector.push(`${TAP}\n${TAP}\n${TAP}\n${TAP}`);

    const result = detector.finish();

    assert.equal(result.results.length, 2);
    assert.equal(result.droppedResults, 2);
});

test("Finalizing a detector repeatedly does not duplicate its results", () => {
    const detector = createTestResultDetector();

    detector.push(SPEC);

    const first = detector.finish();

    detector.push(TAP);

    assert.equal(detector.finish(), first);
    assert.equal(first.results.length, 1);
});

test("Additional framework adapters can be registered independently", () => {
    function createCustomAdapter({ emit }) {
        return {
            line(text) {
                if (text === "CUSTOM_TEST_RUN_COMPLETE") {
                    emit({
                        framework: "custom",
                        format: "custom",
                        completion: "complete",
                        total: 3,
                        passed: 3,
                        failed: 0
                    });
                }
            }
        };
    }

    const detector = createTestResultDetector({
        adapters: [createCustomAdapter]
    });

    detector.push("CUSTOM_TEST_RUN_COMPLETE\n");

    const [result] = detector.finish().results;

    assert.equal(result.framework, "custom");
    assert.equal(result.total, 3);
    assert.equal(result.skipped, null);
});