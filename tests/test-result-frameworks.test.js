const test = require("node:test");
const assert = require("node:assert/strict");

const { createTestResultDetector } = require("../test-results/detector");
const { parseDuration } = require("../test-results/adapters/summary-utils");

const JEST = [
    "PASS tests/example.test.js",
    "FAIL tests/other.test.js",
    "Test Suites: 1 failed, 1 passed, 2 total",
    "Tests:       2 failed, 1 skipped, 7 passed, 10 total",
    "Snapshots:   0 total",
    "Time:        2.45 s",
    "Ran all test suites."
].join("\n");

const VITEST = [
    " RUN  v3.2.0",
    " Test Files  1 failed | 2 passed (3)",
    "      Tests  1 failed | 8 passed | 1 skipped (10)",
    "   Start at  12:00:00",
    "   Duration  1.35s (transform 210ms, setup 0ms, tests 50ms)"
].join("\n");

const PYTEST = [
    "================ test session starts ================",
    "collected 10 items",
    "tests/test_example.py .....F.sxx [100%]",
    "===== 1 failed, 6 passed, 1 skipped, 2 xfailed, 3 warnings in 0.42s ====="
].join("\n");

const MAVEN = [
    "[INFO] --- maven-surefire-plugin:3.5.0:test (default-test) @ example ---",
    "[INFO] Running ExampleTest",
    "[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.2 s",
    "[INFO] Running OtherTest",
    "[ERROR] Tests run: 6, Failures: 1, Errors: 1, Skipped: 1, Time elapsed: 0.3 s",
    "[INFO]",
    "[INFO] Results:",
    "[INFO]",
    "[ERROR] Tests run: 10, Failures: 1, Errors: 1, Skipped: 1",
    "[INFO] BUILD FAILURE"
].join("\n");

const GRADLE = [
    "> Task :app:test",
    "ExampleTest > failingTest FAILED",
    "10 tests completed, 2 failed, 1 skipped",
    "> Task :app:test FAILED",
    "BUILD FAILED in 3s"
].join("\n");

const DOTNET = [
    "Test run for C:\\project\\Example.Tests.dll (.NETCoreApp,Version=v8.0)",
    "Starting test execution, please wait...",
    "Failed!  - Failed: 2, Passed: 7, Skipped: 1, Total: 10, Duration: 123 ms - Example.Tests.dll (net8.0)"
].join("\n");

function detect(source, context = {}) {
    const detector = createTestResultDetector();

    detector.push(source);

    return detector.finish(context).results;
}

function one(source, context = {}) {
    const results = detect(source, context);

    assert.equal(results.length, 1);

    return results[0];
}

test("Jest console summaries preserve test counts, suites and time", () => {
    const result = one(JEST);

    assert.equal(result.framework, "jest");
    assert.equal(result.passed, 7);
    assert.equal(result.failed, 2);
    assert.equal(result.skipped, 1);
    assert.equal(result.total, 10);
    assert.equal(result.suites, 2);
    assert.equal(result.durationMs, 2450);
    assert.equal(result.outcome, "failed");
});

test("Vitest recognizes test files separately from test counts", () => {
    const result = one(VITEST);

    assert.equal(result.framework, "vitest");
    assert.equal(result.passed, 8);
    assert.equal(result.failed, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.total, 10);
    assert.equal(result.suites, 3);
    assert.equal(result.durationMs, 1350);
});

test("Exhaustive Jest and Vitest summaries can establish zero failures", () => {
    for (const source of [
        "Test Suites: 1 passed, 1 total\nTests: 3 passed, 3 total\nTime: 1 s",
        "Test Files 1 passed (1)\nTests 3 passed (3)\nDuration 1s"
    ]) {
        const result = one(source);

        assert.equal(result.passed, 3);
        assert.equal(result.failed, 0);
        assert.equal(result.skipped, null);
        assert.equal(result.outcome, "passed");
    }
});

test("Partial JavaScript summaries do not imply successful completion", () => {
    const result = one([
        "Test Suites: 1 passed, 1 total",
        "Tests: 2 passed, 10 total"
    ].join("\n"), { interrupted: true });

    assert.equal(result.passed, 2);
    assert.equal(result.failed, null);
    assert.equal(result.completion, "incomplete");
    assert.equal(result.termination, "interrupted");
    assert.equal(result.outcome, "unknown");
});

test("pytest separates expected failures and warnings from test failures", () => {
    const result = one(PYTEST);

    assert.equal(result.framework, "pytest");
    assert.equal(result.passed, 6);
    assert.equal(result.failed, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.total, 10);
    assert.equal(result.durationMs, 420);
    assert.deepEqual(result.otherCounts, { xfailed: 2, warnings: 3 });
});

test("Quiet pytest output is recognized when accompanied by runner evidence", () => {
    const result = one("... [100%]\n3 passed in 0.02s");

    assert.equal(result.framework, "pytest");
    assert.equal(result.passed, 3);
    assert.equal(result.failed, 0);
    assert.equal(result.total, 3);
    assert.equal(result.durationMs, 20);

    assert.deepEqual(detect("3 passed in 0.02s"), []);
});

test("pytest collection errors do not fabricate total test counts", () => {
    const result = one([
        "===== test session starts =====",
        "collected 0 items / 1 error",
        "!!!!! Interrupted: 1 error during collection !!!!!",
        "===== 1 error in 0.10s ====="
    ].join("\n"));

    assert.equal(result.errors, 1);
    assert.equal(result.total, null);
    assert.equal(result.passed, null);
    assert.equal(result.completion, "incomplete");
    assert.equal(result.termination, "interrupted");
});

test("pytest no-tests runs do not report a passing test outcome", () => {
    const result = one("===== no tests ran in 0.01s =====");

    assert.equal(result.total, 0);
    assert.equal(result.outcome, "unknown");
});

test("Maven reports aggregate results rather than duplicating test-class results", () => {
    const result = one(MAVEN);

    assert.equal(result.framework, "maven");
    assert.equal(result.total, 10);
    assert.equal(result.passed, 7);
    assert.equal(result.failed, 1);
    assert.equal(result.errors, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.durationMs, null);
});

test("Gradle recognizes explicit test completion counts", () => {
    const result = one(GRADLE);

    assert.equal(result.framework, "gradle");
    assert.equal(result.total, 10);
    assert.equal(result.passed, 7);
    assert.equal(result.failed, 2);
    assert.equal(result.skipped, 1);
});

test("Successful Gradle builds without explicit test statistics remain undetected", () => {
    assert.deepEqual(detect("> Task :test\nBUILD SUCCESSFUL in 1s"), []);
    assert.deepEqual(detect("> Task :test UP-TO-DATE\nBUILD SUCCESSFUL"), []);
    assert.deepEqual(detect("10 tests completed, 2 failed"), []);
});

test("dotnet VSTest summaries preserve exact counts and duration", () => {
    const result = one(DOTNET);

    assert.equal(result.framework, "dotnet");
    assert.equal(result.total, 10);
    assert.equal(result.passed, 7);
    assert.equal(result.failed, 2);
    assert.equal(result.skipped, 1);
    assert.equal(result.durationMs, 123);
});

test("dotnet sub-millisecond duration remains unknown instead of being rounded", () => {
    const result = one("Passed! - Failed: 0, Passed: 1, Skipped: 0, Total: 1, Duration: < 1 ms - Example.dll");

    assert.equal(result.durationMs, null);
    assert.equal(result.outcome, "passed");
});

test("Mixed framework summaries remain distinct and in output order", () => {
    const results = detect([JEST, VITEST, PYTEST, MAVEN, GRADLE, DOTNET].join("\n"));

    assert.deepEqual(results.map(result => result.framework), [
        "jest", "vitest", "pytest", "maven", "gradle", "dotnet"
    ]);
});

test("Every supported framework handles arbitrary streaming boundaries", () => {
    for (const fixture of [JEST, VITEST, PYTEST, MAVEN, GRADLE, DOTNET]) {
        const expected = detect(fixture);

        for (let split = 0; split <= fixture.length; split++) {
            const detector = createTestResultDetector();

            detector.push(fixture.slice(0, split));
            detector.push(fixture.slice(split));

            assert.deepEqual(detector.finish().results, expected);
        }
    }
});

test("Repeated JavaScript summaries are deduplicated without a new run boundary", () => {
    const summary = JEST.split("\n").slice(2).join("\n");

    assert.equal(detect(`${summary}\n${summary}`).length, 1);
    assert.equal(detect(`${JEST}\n${JEST}`).length, 2);
});

test("Separate dotnet test runs with identical counts remain distinguishable", () => {
    const results = detect(`${DOTNET}\n${DOTNET}`);

    assert.equal(results.length, 2);
    assert.deepEqual(results[0], results[1]);
});

test("Malformed or contradictory framework counts are rejected", () => {
    for (const source of [
        "Test Suites: 1 passed, 1 total\nTests: 5 passed, 2 total",
        "Test Files 1 passed (1)\nTests 8 passed (2)",
        "[INFO] Results:\n[INFO] Tests run: 2, Failures: 3, Errors: 0, Skipped: 0",
        "> Task :test\n2 tests completed, 3 failed",
        "Passed! - Failed: 0, Passed: 5, Skipped: 0, Total: 2"
    ]) {
        assert.deepEqual(detect(source), []);
    }
});

test("Unrelated build and console output does not create test summaries", () => {
    const source = [
        "Build successful",
        "Tests: 10 passed, 10 total",
        "3 passed in 0.5s",
        "10 tests completed",
        "[INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0",
        "Passed: 10",
        "BUILD SUCCESSFUL"
    ].join("\n");

    assert.deepEqual(detect(source), []);
});

test("Duration conversion supports explicit time units", () => {
    assert.equal(parseDuration("123ms"), 123);
    assert.equal(parseDuration("2.5 s"), 2500);
    assert.equal(parseDuration("1m 30s"), 90000);
    assert.equal(parseDuration("1h 2m 3s"), 3723000);
    assert.equal(parseDuration("< 1 ms"), null);
    assert.equal(parseDuration("unknown"), null);
});

test("Node summaries cannot account for more tests than their total", () => {
    assert.deepEqual(detect([
        "ℹ tests 3",
        "ℹ pass 3",
        "ℹ fail 2",
        "ℹ duration_ms 10"
    ].join("\n")), []);
});

test("Partial Node summaries with both pass and fail counts remain incomplete", () => {
    const result = one("ℹ tests 10\nℹ pass 2\nℹ fail 0", {
        interrupted: true
    });

    assert.equal(result.completion, "incomplete");
    assert.equal(result.termination, "interrupted");
    assert.equal(result.outcome, "unknown");
});