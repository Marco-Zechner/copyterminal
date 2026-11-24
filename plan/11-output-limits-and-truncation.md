# 11 - Output limits and truncation

Status: Pending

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

## Verification and commit

Test exact boundaries, tiny budgets, oversized lines, multiple tools and compression groups.

Verify that a write operation after budget exhaustion still completes.

Run regression tests, review the diff and commit.

Suggested commit: Enforce streaming line limits and cumulative section output budgets