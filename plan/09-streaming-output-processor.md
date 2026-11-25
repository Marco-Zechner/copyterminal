# 09 - Streaming output processor

Status: Completed

Source: raw.txt sections 5, 6.5 and 11.

Dependencies: 04, 08.

## Objective

Centralize output processing without changing individual tool implementations unnecessarily.

## Architecture

Introduce an output processor under agent/modules/text.

Required pipeline:

1. Tool output stream.
2. Logical line splitting.
3. Blank-line compression.
4. Common-prefix compression.
5. Line-length limiting.
6. Cumulative section output budget.
7. Final output emission.

Implement the streaming foundation now.

Compression and limits are completed in tasks 10 and 11.

## Implementation

- Route all tool output through the common processor.
- Support streamed chunks and returned output.
- Handle incomplete lines across chunk boundaries.
- Handle CRLF split across chunks.
- Preserve logical line ordering and final partial lines.
- Flush pending transformations at tool and section boundaries.
- Keep internal JSON diagnostics separate from human-readable output.
- Preserve Raw output as human-readable, untransformed output.
- Apply transformations only to Processed output.
- Distinguish content from generated structural metadata.
- Keep execution history independent of display transformations.
- Avoid repeatedly rescanning previously emitted output.
- Define bounded buffering and oversized-line handling.
- Define an atomic emission interface for compression groups.

## Acceptance criteria

- Every tool uses the same pipeline.
- Disabled transformations preserve existing human-readable output.
- Arbitrarily split chunks reconstruct the correct logical lines.
- State cannot leak between tools or sections.
- Raw output does not contain internal diagnostic JSON.

## Implementation decisions

- line-splitter.js handles LF, CRLF, standalone CR and incomplete final lines.
- Logical lines exceeding 64 Ki UTF-16 code units are represented as bounded fragments without information loss.
- output-processor.js routes original human-readable output to Raw and processed records to Processed independently.
- Processed output is batched with a preferred 64 Ki code-unit batch size.
- Atomic groups are never divided by the group emitter.
- Diagnostics and execution events bypass display transformations.
- Pending content is flushed at tool, section and structural boundaries.
- History statistics use original output rather than transformed output.
- History totals and section line counts are maintained incrementally.
- Oversized PowerShell heading candidates are counted as ordinary content without retaining an unbounded heading buffer.
- Shell mode continues to display untransformed human-readable output.

## Remaining limitations

- Compression and truncation transformations belong to Tasks 10 and 11.
- Full Raw and Processed output is retained in renderer memory and history.
- Renderer updates still refresh the visible output textarea.
- Individual tools may construct large returned output strings before processing.
- Bounded fragments may split UTF-16 surrogate pairs. Future truncation must account for this.
- Existing tool-generated headers and exit markers remain part of tool output. A partial final line may directly precede an exit marker.
- The atomic group emitter preserves groups but does not yet enforce section output budgets.

## Verification results

- All 154 automated regression tests passed.
- Returned and streamed Agent output passed manual verification.
- Partial lines and diagnostic separation passed runtime verification.
- Structured PowerShell failure detection and recovery passed.
- Shell Raw and Processed output matched.
- Renderer and history behavior were manually accepted by the user.

## Verification and commit

Test chunk boundaries, empty output, incomplete final lines and every stream type.

Run regression tests, review the diff and commit.

Suggested commit: Introduce shared streaming agent output processor