# 15E - Output syntax highlighting

Status: Pending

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