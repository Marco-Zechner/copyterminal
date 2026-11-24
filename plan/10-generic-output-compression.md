# 10 - Generic output compression

Status: Pending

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

## Verification and commit

Add round-trip decoding tests, randomized chunk-boundary tests and large-stream tests.

Run regression tests, review the diff and commit.

Suggested commit: Add reversible streaming blank-line and prefix compression