# 06 - Replace tool improvements

Status: Pending

Source: raw.txt section 7.2 and REPLACE TOOL IMPROVEMENTS appendix.

Dependencies: 04, 05.

## Objective

Make literal replacements predictable, verifiable and safe.

## Replacement count

- Default to replacing one occurrence.
- count=N replaces up to N occurrences.
- count=0 replaces all occurrences.
- Reject invalid counts.
- Report zero matches clearly.
- Add optional expected=N for the actual replacement count.
- Validate the expected count before modifying the file.

## Matching

- Normalize CRLF and LF for matching.
- Preserve the target file's line-ending behavior.
- Keep exact literal matching as the default.
- Report matching line numbers and replacement counts.
- Improve diagnostics for indentation and whitespace differences.

## Optional whitespace-insensitive mode

- Require explicit opt-in.
- Preview the proposed match before applying it.
- Provide a dry-run or equivalent validation mechanism.
- Reject ambiguous matches.
- Do not silently fall back from exact to fuzzy matching.

## Optional regex mode

Evaluate whether regex replacements are useful enough to justify the complexity.

If implemented, require explicit opt-in and document replacement-group semantics.

Otherwise record why the feature is deferred.

## Renderer

Update the replace tool form and raw source serialization.

## Acceptance criteria

- An omitted count replaces exactly one occurrence.
- count=0 replaces every occurrence.
- Incorrect expected counts prevent all modifications.
- Zero matches are clearly reported.
- CRLF and LF matching works without corrupting line endings.
- Optional matching modes never activate implicitly.

## Verification and commit

Test duplicate matches, zero matches, expected-count mismatches and whitespace differences.

Run regression tests, review the diff and commit.

Suggested commit: Improve replace matching, count validation and diagnostics