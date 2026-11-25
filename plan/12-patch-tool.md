# 12 - Unified diff patch tool

Status: Completed

Source: raw.txt section 8.

Dependencies: 04, 05, 07, 08, 09.

## Objective

Implement a safe single-file unified-diff patch tool.

## Syntax

Invocation uses the new ~~:patch prefix.

Arguments:

- path: required target file.
- dryRun: false by default.
- expectedHash: optional SHA-256 guard.

A unified diff code block follows the invocation.

File headers are optional because path identifies the target.

## Implementation

- Register the tool and its parser support.
- Implement a rendered patch editor.
- Read the original target.
- Validate expectedHash when supplied.
- Parse and validate unified-diff hunk headers.
- Use original-file line numbers to identify hunk positions.
- Require exact context and removal-line matches.
- Validate hunk counts, ordering and overlapping ranges.
- Support multiple hunks.
- Apply changes to an in-memory copy.
- Reject malformed, ambiguous or unmatched hunks.
- Do not use fuzzy matching.
- Never write until every hunk has validated.
- dryRun validates without writing.
- Reuse atomic file modification utilities.
- Preserve encoding, BOM, line endings and final-newline behavior.
- Handle unified-diff final-newline metadata explicitly.
- Report hunk counts and added/removed line counts.

## Acceptance criteria

- Valid single and multiple hunks apply correctly.
- Invalid later hunks leave the original file untouched.
- Hash mismatches prevent modifications.
- dryRun performs no writes.
- Missing file headers are accepted.
- File characteristics remain intact.
- Patch participates in section policies and output processing.

## Implementation decisions

- The unified diff engine is independent of filesystem operations.
- Both old-file and new-file hunk coordinates are validated.
- Context and removal records require exact matches at the declared positions.
- Empty ranges use standard unified-diff insertion and deletion coordinates.
- Overlapping, reversed and ambiguous insertion hunks are rejected.
- Optional paired file headers are descriptive; the invocation path identifies the target.
- Multi-file patches, Git-specific preambles and file creation/deletion headers are unsupported.
- Every hunk validates before any modified bytes are published.
- Existing atomic-write utilities provide hash validation, concurrent-change detection and temporary-file cleanup.
- Dry runs report current and proposed SHA-256 hashes without writing.
- Byte-identical patches do not rewrite the target.
- Encoding, BOM and uniform line endings are preserved.
- Original final-newline behavior is preserved for nonempty results.
- Explicit final-newline markers are validated; changing the existing convention is unsupported.
- Empty files use LF as the default line ending.
- Generated patch confirmations, hashes and errors are structural output.
- Patch participates in section limits, cancellation and failure policies.
- The rendered editor supports path, expectedHash, dryRun and unified diff content.
- Edited patch payloads serialize using diff-labelled fences.

## Verification results

- All 293 automated tests passed, including 34 tests added during Task 12.
- All eleven registered tools passed end-to-end protocol verification.
- Exact hunk matching, coordinate validation and multi-hunk application passed.
- Atomic failure behavior and concurrent-change detection passed.
- Encoding preservation passed across 24 format combinations.
- Rendered editor argument and payload round-trip tests passed.
- Section policies and output-limit integration passed.
- Manual verification completed after restarting CopyTerminal.
- All 17 requested manual tool calls returned.
- Exactly two intentional failures occurred, with no unexpected failures.
- The proposed dry-run hash exactly matched the subsequently applied patch hash.
- Both invalid later hunks and stale expectedHash values left the file unchanged.
- Patch metadata remained intact under a five-character line limit.
- Exact final contents and final-newline preservation were verified.
- The temporary verification file was deleted successfully.
- Rendered editor behavior is covered by automated tests; visual inspection was not independently confirmed.

## Remaining limitations

- Patches require an existing target file.
- Mixed line endings and unsupported encodings are rejected.
- Fuzzy matching and automatic hunk relocation are intentionally unsupported.
- The patch and target file are processed in memory.
- Atomic publication cannot eliminate every possible external filesystem race.
- Syntax highlighting is deferred to Task 12.5.

## Verification and commit

Test valid, invalid, overlapping and partially mismatched hunks.

Compare target bytes before and after failed operations.

Run regression tests, review the diff and commit.

Suggested commit: Add validated atomic single-file unified diff patch tool