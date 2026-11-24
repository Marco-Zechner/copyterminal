# 12 - Unified diff patch tool

Status: Pending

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

## Verification and commit

Test valid, invalid, overlapping and partially mismatched hunks.

Compare target bytes before and after failed operations.

Run regression tests, review the diff and commit.

Suggested commit: Add validated atomic single-file unified diff patch tool