# 10 - Generic output compression

Status: Completed

Source: raw.txt section 6.

Dependencies: 09.

## Objective

Implement combineLines as a reversible, generic streaming representation of tool output.

## Blank-line compression

- Compress runs of six or more consecutive empty lines.
- Preserve runs of five or fewer unchanged.
- Do not classify whitespace-only lines as empty.
- Preserve exact original empty-line counts.
- Use the marker [BLANK_LINES count=N].
- Do not cross tool boundaries.

## Common-prefix compression

Represent matching groups using:

[COMMON_PREFIX count=2 prefix="shared prefix"]
|first suffix
|second suffix

Requirements:

- Encode prefixes using JSON string escaping.
- Count the exact number of following suffix lines.
- Remove exactly one leading pipe to reconstruct each suffix.
- Preserve original suffixes beginning with pipes.
- Escape raw lines that resemble reserved structural markers.
- Define unambiguous decoding rules.

## Grouping

- Use single-pass streaming with bounded lookahead.
- Maintain the current candidate group and common prefix.
- Cache longest-common-prefix comparisons.
- Keep the last candidate line pending.
- Detach a pending line when the following pairing is substantially better.
- Preserve original ordering.
- Implement the lookahead example from raw.txt section 6.3.

## Restrictions

- Groups require at least two lines.
- Only compress when the encoded representation saves characters.
- Ignore whitespace-only common prefixes.
- Define meaningful minimum prefix length and net savings.
- Bound group size and maximum prefix length.
- Bypass prefix compression for oversized candidate lines.
- Emit groups atomically.
- Never combine lines across tool boundaries.

## Design decision

The grouping examples in raw.txt are conceptual.

Some short example groups may not actually save characters after adding metadata.

Test grouping decisions separately from the final net-savings requirement.

## Acceptance criteria

- Compression works for paths, source code, ignore rules and arbitrary text.
- Decoding reconstructs the original logical lines and ordering.
- The lookahead grouping case works.
- No incomplete compression groups are emitted.
- Memory use remains bounded by configured internal limits.
- Compression never modifies actual files or tool input.

## Implementation decisions

- Compression is enabled per section with combineLines=true and disabled by default.
- Raw output, diagnostics and execution history remain independent of compression.
- Blank-line runs of six or more lines use [BLANK_LINES count=N].
- Uniform blank-line runs inherit the marker's line ending.
- Mixed endings use an optional endings="..." field with L/C/R codes for LF/CRLF/CR.
- Blank-line groups are bounded to 4096 lines.
- Reserved marker-like content is escaped with [LITERAL] followed by one space.
- Common-prefix headers encode the shared prefix using JSON string escaping.
- Each suffix line begins with one additional pipe.
- Grouping uses one-line lookahead and cached common-prefix lengths.
- A stronger pairing requires at least four additional prefix characters and a 25% increase.
- Minimum shared prefix length: 8 UTF-16 code units.
- Minimum net prefix-compression savings: 4 code units.
- Maximum prefix length: 1024 code units.
- Maximum candidate line length: 8192 code units.
- Maximum prefix group size: 64 lines.
- Oversized and fragmented lines bypass prefix compression.
- Compression groups are emitted atomically.
- Pending groups flush at tool, section and structural boundaries.
- Section settings reset without leaking compression state.

## Remaining limitations

- Grouping is a bounded greedy heuristic, not globally optimal.
- Blank-line markers may increase the character count of short runs.
- Very long blank-line runs may produce multiple markers.
- Processed output may temporarily lag behind Raw while candidates are pending.
- The reference decoder operates on compression-enabled tool output with known boundaries.
- Full Raw and Processed output remains stored in memory.
- Line-length limits and cumulative section budgets belong to Task 11.

## Verification results

- All 198 automated regression tests passed, including 44 new compression tests.
- Round-trip reconstruction passed for mixed endings, reserved markers, Unicode, arbitrary chunk boundaries and large streams.
- The original lookahead grouping example passed.
- Returned, streamed, failed and interrupted tool integration tests passed.
- Runtime verification confirmed common-prefix compression, blank-line compression, literal escaping, unchanged Raw output, section resets and tool boundary isolation.
- All eight manual test tool calls succeeded.

## Verification and commit

Add round-trip decoding tests, randomized chunk-boundary tests and large-stream tests.

Run regression tests, review the diff and commit.

Suggested commit: Add reversible streaming blank-line and prefix compression