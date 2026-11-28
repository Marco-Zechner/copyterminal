# 15A - Test result detection and history summaries

Status: Complete

Implemented:
- Centralized, bounded streaming test-result detection with a normalized result model and extensible adapter registration.
- Adapters for Node.js spec, TAP, Jest, Vitest, pytest, Maven Surefire, Gradle and dotnet VSTest console output.
- Original human-readable output capture before Agent compression, truncation and output budgets.
- Independent Agent tool and Shell execution result metadata.
- Multiple test summaries per execution, duplicate summary protection and incomplete result handling.
- Full-width history summaries with outcome colors, duration, available counts and detailed tooltips.
- Independent test-result and tool-execution status.

Verification:
- 41 detector and framework fixture tests passed.
- 12 execution integration tests passed.
- 8 history rendering tests passed.
- 22 existing Agent regression tests passed.
- Complete regression suite passed.
- Real Node.js spec and TAP reporter output verified.
- Manual Agent and Shell execution verified, including intentional test failures, multiple test runs, full-width history summaries and a zero-character output budget.

Limitations:
- Unsupported or ambiguous reporter output remains undetected.
- Node.js dot reporter does not expose sufficient reliable summary statistics.
- Concurrent interleaved runner output and identical summaries without observable run boundaries can be ambiguous.
- Frameworks other than Node.js were verified using representative fixtures.
- Abrupt runner failures without recognizable test output remain undetected.
- Extreme narrow-panel behavior and tooltip presentation were not separately verified manually.
- Programmatic adapter registration is supported; optional user-configurable declarative patterns and their preview UI are deferred.

Potential visual polish:
- Consider neutral styling for zero failed tests.
- Suppress the empty section placeholder in Shell history when test summaries are present.

Dependencies: 09, 10, 11.

## Objective

Automatically recognize test execution results and display concise summaries in run history, regardless of the nesting level of the corresponding tool.

## History presentation

- Display passed, failed, skipped and other available test counts.
- Use green for passed, red for failed, purple or neutral colors for skipped and other results.
- Display test duration when available.
- Render the summary at the full available history panel width without section or tool indentation.
- Associate each summary with its originating execution.
- Place summaries immediately after their originating tool.
- Do not duplicate the tool row.
- Keep summaries compact and prevent awkward wrapping when the panel becomes narrow.
- Provide detailed information through a tooltip or expandable detail view.

## Detection architecture

Implement a centralized, extensible test-result detection system.

Use framework-specific adapters that produce a shared normalized result structure.

Do not put framework-specific parsing logic directly into individual tools or the history renderer.

Potential normalized fields:

- Framework or result format.
- Passed tests.
- Failed tests.
- Skipped tests.
- Cancelled tests.
- Pending tests.
- Other framework-specific statuses.
- Total tests.
- Suite counts.
- Duration.
- Completion status.
- Originating tool or execution identifier.

Missing counts must remain unknown rather than being incorrectly reported as zero.

## Initial framework support

Investigate and implement reliable adapters for:

- TAP, including the Node.js test runner.
- Jest.
- Vitest.
- pytest.
- Maven and Gradle test output.
- dotnet test.

Prefer standardized or machine-readable results when available.

Do not modify arbitrary user test commands merely to enable detection.

Frameworks with unsupported or ambiguous output should remain undetected rather than produce misleading statistics.

## Custom framework support

Provide an extensible adapter registration mechanism.

Investigate user-configurable declarative patterns for custom test runners.

If configuration is implemented:

- Validate patterns and required fields.
- Bound input size and matching work.
- Support named fields and unit conversion.
- Provide a preview using example test output.
- Do not execute arbitrary configuration code.

## Integration

- Support Agent and Shell executions.
- Inspect original human-readable output before compression or truncation.
- Handle arbitrary streaming chunk boundaries.
- Support multiple test runs within a single command.
- Avoid duplicate results when summaries are repeated.
- Keep test results separate from tool execution statistics.
- Do not infer a successful test run solely from process exit code.
- Distinguish failing tests, incomplete test runs and runner crashes.
- Preserve existing output and execution semantics.

## Acceptance criteria

- Node.js test output produces correct test counts.
- Passing and failing test runs produce appropriate history styling.
- Multiple test executions remain distinguishable.
- Missing values do not become fabricated zero counts.
- Compressed or truncated output does not break detection.
- Unrelated console output does not produce false test summaries.
- Summaries have no section or tool indentation.
- Narrow history panels remain usable.
- Shell and Agent executions both support detection.

## Verification and commit

Use representative output fixtures from supported frameworks.

Test streaming boundaries, malformed output, repeated summaries, partial runs and mixed console output.

Verify history rendering manually and run the complete regression suite.

Suggested commit: Detect test execution results and display history summaries