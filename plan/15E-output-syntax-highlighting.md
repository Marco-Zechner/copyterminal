# 15E - Output syntax highlighting

Status: Complete

Implemented:
- Authoritative structural output metadata retained through processing and IPC.
- Independent Raw and Processed output decoration ranges.
- Explicit provenance for generated compression and truncation markers.
- Shared Agent invocation syntax highlighting.
- Read-tool language classification using the requested file extension.
- Git status and unified diff highlighting.
- Neutral rendering of PowerShell warnings preceding Git diffs.
- Semantic colors for run headings, execution metadata, warnings, failures and successful exit statuses.
- Safe interpretation of sixteen ANSI foreground colors.
- Display-only removal of complete ANSI SGR sequences.
- Bidirectional coordinate mapping between normalized source and visible ANSI-stripped output.
- Exact preservation of original output strings, physical line endings and ANSI sequences.
- Independent decoration metadata retained and restored through execution history.
- Bounded streaming rendering with a 150 ms update interval and immediate completion flush.
- Selection and viewport preservation while output accumulates.
- Independent plain-text fallback for oversized Raw and Processed output.
- Existing test result summaries remain independent of syntax decoration.
- User-defined output prefix and suffix content remains unclassified.

Verification:
- Complete regression suite passed with 797 tests.
- Final targeted correction suite passed with 59 tests.
- All 27 Electron workspace checks passed.
- All 10 standalone Electron editor checks passed.
- Exact clipboard IPC assertions passed for both output views and oversized output.
- Automated streaming selection and viewport preservation checks passed.
- Automated history restoration and metadata isolation checks passed.
- Manual screenshots confirmed Agent invocation, JavaScript, JSON, Git status, Git diff, compression, truncation and execution status highlighting.
- Manual screenshots after restart confirmed clean Shell ANSI rendering and the Git warning correction.
- Git diff validation passed.

Limitations:
- Highlighting uses throttled bounded snapshots rather than an incremental lexer.
- Highlighting falls back to plain text above 200000 source characters, 5000 lines or 10000 characters per line.
- Decoration metadata is limited to 20000 ranges per output representation and 4096 ranges per processed batch.
- ANSI support is limited to sixteen foreground colors; full terminal emulation is not implemented.
- Complete SGR sequences are hidden only when a valid display projection is available.
- Unsupported terminal controls and incomplete escape sequences may remain visible.
- The Copy button preserves original output, while native selection copying returns visible text.
- Git command classification is deliberately conservative.
- Git diff highlighting excludes warnings before the first diff header but does not parse arbitrary interleaved diagnostics.
- Compressed and truncated source fragments may lose their original language context.
- Coordinate mapping operates on normalized UTF-16 source offsets; physical line-ending conversion remains separate.
- Existing Electron CSP and mock IPC warnings remain outside this task's scope.

Source: User-requested coloring of Shell, Agent, raw and processed output.

Dependencies: 12.5, 12.6, 15A.

## Objective

Improve output readability using semantic colors without changing retained or copied output text.

## Highlighting strategies

- Investigate ANSI color handling for Shell output.
- Preserve exact raw output including any escape sequences.
- Treat escape sequences as data and never interpret them as executable content.
- Support recognized ANSI styling safely where useful.
- Highlight Agent invocation headers with the shared Agent tokenizer.
- Highlight structured result metadata, statuses, failures and warnings.
- Highlight read-tool file contents according to the target language where metadata permits.
- Highlight Git status and unified diff output.
- Integrate Task 15A test summaries consistently.
- Distinguish processed compression and truncation markers.
- Keep unknown command output as ordinary readable text.
- Avoid guessing severity from arbitrary substrings when structured metadata exists.

## Architecture

- Prefer authoritative output metadata over parsing display strings.
- Reuse the shared syntax highlighting infrastructure.
- Maintain separate raw and processed output representations.
- Keep output decoration independent from actual copied or saved content.
- Handle streaming output and incomplete lines.
- Avoid full-document retokenization for every output chunk.
- Use bounded processing and plain-text fallback for large output.
- Preserve selection, copying, scrolling and history restoration.
- Support the output prefix/suffix regions.
- Keep source and output range information available for Task 15F.

## Acceptance criteria

- Shell and Agent output remain textually unchanged.
- Structured failures and successful results are visually distinguishable.
- Known code and diff output receives appropriate highlighting.
- Processed compression markers are identifiable.
- Streaming large output remains responsive.
- Copying output returns the original corresponding text.
- Unrecognized output remains readable.
- Raw and processed views display consistent execution status.

## Verification and commit

Test output classification, ANSI handling, streaming boundaries, compression markers, exact text preservation and large output.

Manually verify both execution modes and output views.

Run regression tests, review the diff and commit.

Suggested commit: Add semantic highlighting to Shell and Agent output