# 09 - Streaming output processor

Status: Pending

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

## Verification and commit

Test chunk boundaries, empty output, incomplete final lines and every stream type.

Run regression tests, review the diff and commit.

Suggested commit: Introduce shared streaming agent output processor