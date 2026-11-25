# compression - Processed output encoding

## Purpose

Reduce repetitive output while preserving its meaning and making omissions explicit.

Compression is an output-processing feature, not an executable tool.

## Syntax

```text
~~:section combineLines=true maxOutputChars=12000 maxLineLength=2000
~~:read path="example.txt"
```

Retrieve this reference using `~~:help tool="compression"`.

## Processing order

1. Blank-line compression.
2. Common-prefix compression.
3. Content line-length limiting.
4. Cumulative section output budgeting.

Compression is enabled only when combineLines=true. Raw output remains untransformed.

Compression groups do not cross tool boundaries. Structural metadata does not participate in ordinary content compression.

## Blank-line encoding

Example:

```text
[BLANK_LINES count=8]
```

Replace the entire marker line, including its terminator, with eight empty line terminators of the same type as the marker's terminator.

Only genuinely empty lines are compressed. Whitespace-only lines are not blank lines.

Groups contain between 6 and 4096 empty lines.

Mixed newline runs include an explicit sequence:

```text
[BLANK_LINES count=6 endings="LCLCRR"]
```

Decode each character in endings as follows:

- L: LF
- C: CRLF
- R: standalone CR

The number of ending codes equals count. Use these endings instead of the marker's own terminator.

## Common-prefix encoding

Example:

```text
[COMMON_PREFIX count=3 prefix="src/components/example/"]
|first.js
|second.js
|third.js
```

Decode the prefix as a JSON string. Consume exactly the following count lines.

For each suffix line, remove exactly one leading pipe, prepend the decoded prefix and preserve that suffix line's original terminator.

An empty suffix is represented by a pipe alone. A literal pipe at the beginning of a suffix is represented by two pipes.

Do not recursively interpret reconstructed lines as compression markers.

Common-prefix groups contain 2 to 64 lines, with a shared prefix of 8 to 1024 UTF-16 code units. Candidate lines are limited to 8192 code units. Compression is applied only when the encoded group saves at least four code units.

## Literal escaping

Original content beginning with reserved compression prefixes is escaped when necessary:

```text
[LITERAL] [BLANK_LINES count=8]
```

Remove exactly one leading `[LITERAL] ` sequence and treat the remainder as ordinary content. Do not decode it again.

Reserved prefixes are `[BLANK_LINES`, `[COMMON_PREFIX` and `[LITERAL]`.

Literal escaping is used only in compression-enabled content. Do not interpret marker-looking text from an uncompressed section as encoded output.

## Line truncation

When maxLineLength is configured, oversized content lines are shortened after compression.

With truncateDirection=end, the beginning is retained:

```text
retained text [TRUNCATED: 400 chars omitted from end]
```

With truncateDirection=start, the end is retained:

```text
[TRUNCATED: 400 chars omitted from start] retained text
```

When a complete annotation cannot fit, a compact ellipsis is used.

A compressed suffix always retains its required leading pipe. With maxLineLength=1, only that pipe may remain.

Line limits count UTF-16 code units, including annotations and escape prefixes, but excluding the line terminator.

Compression headers and other structural metadata are exempt from line truncation. A reconstructed common-prefix line may therefore exceed maxLineLength.

Truncated content cannot be reconstructed exactly.

## Section output budget

maxOutputChars limits cumulative Processed output in a section, including line endings, compression markers, structural metadata and omission summaries.

The budget preserves output order. Once output is omitted, later content groups do not resume simply because they are smaller.

Compression groups are retained or omitted as complete units.

The output processor reserves room for a summary when necessary. If the complete section fits without omissions, the reserved tail is released.

A complete summary has this form:

```text
[SECTION OUTPUT SUMMARY]
Additional output omitted: 500 characters
Lines truncated: 3
Characters omitted by line truncation: 120
Compact truncations: 1
```

A smaller budget may use:

```text
[O=500 L=3 C=120 M=1]
```

- O: Transformed output code units omitted by the section budget.
- L: Number of content lines truncated by the line limiter.
- C: Content code units omitted by line truncation.
- M: Number of compact line truncations.

O and C refer to different processing stages. They are not an exact combined count of lost original source characters.

Extremely small budgets may show only an ellipsis, or no summary at all. Exact statistics remain available in execution history.

The final run footer is outside section budgets.

## Limitations

Compression without truncation is reversible when decoded with the original line endings and tool/section boundaries.

Line truncation and budget omission are lossy. Inspect Raw output or repeat the inspection with narrower scope and larger limits if exact omitted content is needed.

Output limits do not cancel tools and are not execution failures.