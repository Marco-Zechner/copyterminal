# 15D - Live syntax diagnostics

Status: Complete

Implemented:
- Authoritative Agent parser diagnostics with exact UTF-16 source ranges.
- Parse-only Windows PowerShell validation through a separate bounded asynchronous process.
- Independent diagnostic IPC endpoints without execution side effects.
- Shared 400 ms debounce, single-flight request scheduling and stale-response rejection.
- Exact effective-source validation across prefix, raw and suffix, including unsynchronized rendered edits.
- Independent diagnostic summary with pending, valid, error, warning and unavailable states.
- Red error markers, amber warning markers, wavy underlines and zero-length insertion markers.
- Diagnostic details through gutter marker tooltips, accessible descriptions and source selection.
- Exact range projection across mixed line endings, Unicode and virtual region separators.
- Diagnostic decoration independent of syntax tokenization.
- Tools and Grid module-level diagnostic indicators without rebuilding forms or synchronizing unsaved edits.
- Preservation of existing execution status, output, history and parser behavior.

Verification:
- All 62 new diagnostic tests passed.
- Actual Windows PowerShell parser tests verified incomplete input, precise Unicode offsets and non-execution.
- All 24 Electron workspace checks passed.
- All 10 standalone Electron editor checks passed.
- Browser tests verified diagnostic geometry, scrolling, rendered edits and stale asynchronous responses.
- Execution IPC assertions confirmed that validation did not trigger additional executions.
- Complete regression suite passed with 696 tests.
- Manual runtime appearance and behavior accepted by the user.
- Git diff validation passed.

Limitations:
- Agent validation reports the first fatal parser error; unknown-content warnings are reported after fatal errors are corrected.
- Agent validation is limited to 1048576 UTF-16 code units and 100 reported warnings.
- Shell validation is limited to 262144 UTF-16 code units, 100 diagnostics and an eight-second process timeout.
- Potential external PowerShell parse-time dependencies are conservatively excluded from live validation. This can produce false positives inside strings and comments.
- PowerShell parse-time dependency filtering is a precaution, not a complete security sandbox.
- Embedded payloads are not independently validated.
- Rendered Tools and Grid use module-level rather than individual field diagnostics.
- Unavailable validation is retried after source changes.
- Existing Electron CSP and mock IPC warnings remain outside this task's scope.

Source: User-requested editor validation feedback.

Dependencies: 12.5, 12.6, 13, 14, 15B.

## Objective

Display precise syntax and unknown-content diagnostics while editing without executing input.

## Shell diagnostics

- Use the actual Windows PowerShell parser for syntax validation.
- Parse only; never evaluate or execute user input.
- Return structured diagnostic messages and source ranges.
- Display red syntax underlines at invalid locations.
- Handle incomplete input while typing.
- Debounce validation and avoid spawning a process per keystroke.
- Prevent outdated diagnostic results from replacing newer results.
- Bound parser work and provide graceful failure behavior.

## Agent diagnostics

- Reuse authoritative Agent parser diagnostics.
- Map errors to exact source ranges across prefix, raw and suffix.
- Display red gutter markers beside invalid or unknown sections.
- Place syntax underlines at the relevant offending or expected location.
- Distinguish fatal syntax errors from permitted unknown content in messages.
- Unknown content remains non-executable and is not made fatal merely by highlighting it.
- Handle missing markers, malformed arguments, unknown tools and malformed fences.
- Support zero-length diagnostic locations and end-of-document errors.
- Provide useful diagnostics in Raw, Tools and Grid where practical.

## Editor integration

- Put diagnostic markers between the line-number gutter and editor text.
- Keep markers aligned during scrolling, resizing and folding.
- Use the unified source offset mapping.
- Keep diagnostic decoration independent of syntax tokenization.
- Do not mutate source text.
- Provide diagnostic details on hover, focus or explicit selection.
- Use accessible visual and textual distinctions.
- Keep expensive validation asynchronous and bounded.

## Scope

- Syntax validation, not PowerShell runtime correctness or static type checking.
- Do not run tools to validate Agent syntax.
- Embedded payload syntax diagnostics may be added where reliable parsers are already available.
- No new language server dependency without separate approval.

## Acceptance criteria

- Invalid PowerShell syntax produces accurate underlines.
- Invalid Agent invocations show a gutter marker and syntax location.
- Unknown content shows a warning marker without becoming executable or fatal.
- Diagnostics follow the complete input source.
- Correcting a syntax problem clears the corresponding diagnostic.
- Stale asynchronous responses never overwrite current diagnostics.
- Existing parser and execution behavior remains unchanged.

## Verification and commit

Test parser diagnostics, range mapping, incomplete input, stale results, cancellation and non-execution guarantees.

Manually verify marker alignment and diagnostic readability.

Run regression tests, review the diff and commit.

Suggested commit: Add live Shell and Agent syntax diagnostics