# 11 - Output limits and truncation

Status: Completed

Source: raw.txt sections 5.1, 5.2, 5.3 and 6.5.

Dependencies: 08, 09, 10.

## Objective

Enforce predictable output limits without interrupting tool execution.

## Line length limit

- Apply maxLineLength after compression.
- Treat CRLF as one logical line break.
- Exclude CR from content character counts.
- Support truncateDirection=end and truncateDirection=start.
- Preserve as much of the selected side as possible.
- Include the truncation marker within the configured line limit.
- Report exact omitted character counts.
- Use compact markers for exceptionally small limits.
- Track exact counts in the final summary when compact markers are necessary.
- Preserve compression context for truncated suffix lines.
- Exempt generated structural metadata from line-length limits.
- Avoid buffering arbitrarily large lines when limits permit bounded processing.

Define consistent character-count semantics for Unicode and JavaScript strings.

## Cumulative section budget

- Apply maxOutputChars across all tools in a section.
- Count final transformed output.
- Include markers, separators and compression metadata.
- Stop forwarding output when the remaining budget is exhausted.
- Do not cancel tools or subsequent file modifications.
- Continue transformation and accounting without buffering omitted output.
- Track the exact additional transformed character count.
- Reserve space for the final summary.
- Emit compression groups atomically.

## Section summaries

Report:

- Additional output omitted by the section budget.
- Number of truncated lines.
- Number of original characters omitted by line truncation.

Define explicit behavior for budgets too small to contain complete summary metadata.

Never silently exceed an accepted hard budget.

Avoid double-counting line truncation and section-budget omission.

## Acceptance criteria

- Limits are cumulative and reset at section boundaries.
- Compression happens before truncation.
- Both truncation directions work.
- Exact omitted counts are correct.
- Structural metadata is exempt from line limits but counts toward section budgets.
- Compression groups are never partially emitted.
- Tools continue executing after output is exhausted.
- Output limiting does not mark tools as failed.

## Implementation decisions

### Streaming line limiter

- Character counts use JavaScript UTF-16 code units.
- Logical line endings are excluded from line-length limits.
- Truncation happens after blank-line and common-prefix compression.
- Both truncation directions preserve as much selected content as possible.
- Full truncation markers include exact omitted character counts.
- Compact truncations use a single ellipsis when the full marker cannot fit.
- Retained content never splits a surrogate pair at the truncation boundary.
- The limiter retains at most the configured line length plus one additional code unit.
- Compression suffix pipes remain intact, including at a one-character line limit.
- Literal escapes remain intact where possible; tiny limits avoid ambiguous partial escape markers.
- Synthetic suffix pipes and literal escape characters consume output space but are excluded from original-content omission counts.

### Cumulative section budget

- The budget counts transformed output, including structural metadata, line endings and truncation markers.
- Compression groups are accepted or omitted atomically.
- Output remains an ordered prefix; later smaller groups cannot bypass an omitted group.
- A bounded pending tail reserves room for the final summary.
- If no summary is needed, the pending tail is released without unnecessary truncation.
- Full summaries are preferred, followed by compact exact summaries and a single ellipsis.
- Zero-character budgets emit no section text.
- Exact counters remain available through section-end events.
- Sections whose summaries cannot contain exact counts receive a compact entry in the run footer.
- Run-level headers and footers are outside section budgets.
- Line truncation and section-budget omissions are counted separately.

### Structural metadata and history

- Returned tool results identify structural prefix and suffix spans explicitly.
- Streamed PowerShell and Git headers and exit markers are classified at their source.
- File-operation confirmations, hashes and read metadata bypass line truncation.
- Structural metadata still consumes the section budget.
- Raw output retains original tool content independently of Processed output.
- History stores exact section omission statistics and displays them independently of execution status.
- The Copy button uses stored output strings instead of newline-normalized textarea values.

## Remaining limitations

- Raw and Processed output remain stored in memory.
- A very large configured line limit permits a correspondingly large retained line buffer.
- Summary reservation may delay some Processed output until section completion.
- A one-character budget may emit an ellipsis immediately adjacent to the following section's output.
- A one-character compressed suffix retains only its pipe; aggregate statistics report the missing content.
- External clipboard consumers may normalize line endings.
- Compression followed by truncation is intentionally lossy; Raw retains the original tool content.

## Verification results

- All 259 automated tests passed, including 61 tests added during Task 11.
- Streaming line limits, Unicode boundaries, compression context and literal escaping passed.
- Cumulative budgets, exact-fit output, tiny budgets and atomic compression groups passed.
- Returned and streamed output integration passed.
- Actual filesystem writes after complete output exhaustion passed.
- Failure and interruption handling passed.
- History retains exact omission statistics independently of execution status.
- Manual verification completed after restarting the application.
- All 18 requested manual test tools returned.
- The deliberate PowerShell failure produced exactly one execution failure and exit code 1.
- Subsequent tools executed successfully.
- Both truncation directions produced correct omitted character counts.
- Compression metadata and read hashes remained intact.
- A zero-budget write created the expected file, which was read and deleted in a later section.
- Compact summaries and run-footer omission statistics appeared as expected.
- The history screenshot confirmed visible omission statistics and correct success/failure status.
- Raw preservation is covered by automated tests; the manual Raw view was not independently inspected.

## Verification and commit

Test exact boundaries, tiny budgets, oversized lines, multiple tools and compression groups.

Verify that a write operation after budget exhaustion still completes.

Run regression tests, review the diff and commit.

Suggested commit: Enforce streaming line limits and cumulative section output budgets