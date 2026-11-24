# 03 - Optimize tree and search

Status: Completed

Source: raw.txt section 3.4.

Dependencies: 01, 02.

## Objective

Replace unnecessary full-tree and full-file-list construction with bounded traversal.

## Tree implementation

- Use the shared depth-limited DFS walker.
- Apply ignore rules before entering directories.
- Preserve deterministic sorting.
- Do not descend below the requested depth.
- Stop traversal when maxEntries is reached.
- Do not scan omitted directories merely to calculate exact totals.
- Report incomplete results and lower-bound counts where appropriate.

## Search implementation

- Discover and search files during the same DFS traversal.
- Do not collect the entire file list first.
- Respect maxFiles, maxEntries and depth.
- Stop immediately after reaching the configured limits.
- Preserve regex, case sensitivity and context lines.
- Preserve binary-file, file-size and scan limits.
- Report incomplete results without additional unnecessary scanning.

## Architecture

The shared walker owns traversal and filtering.

Tree and search own their respective processing and output formatting.

## Acceptance criteria

- Small depth limits prevent deeper filesystem access.
- Entry and file limits stop actual work, not just displayed output.
- Search does not precollect all files.
- all=true retains all resource limits.
- Results remain deterministic.
- Existing search and tree arguments still work.

## Verification and commit

Use instrumented filesystem fixtures to verify that excluded and overly deep directories are never visited.

Test large directory structures.

Run regression tests, review the diff and commit.

Suggested commit: Make tree and search traversal bounded and incremental