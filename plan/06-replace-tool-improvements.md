# 06 - Replace tool improvements

Status: Completed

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

## Implemented conventions

- count defaults to 1. A count of 0 removes the replacement limit.
- Matches are literal, case-sensitive and nonoverlapping by default.
- expected validates the number of selected replacements, not the total number of occurrences in the file.
- To require exactly one occurrence in the entire file, use count=0 expected=1.
- Zero matches are a structured failure unless expected=0 explicitly permits them.
- Report original one-based match line numbers. Repeated line numbers indicate multiple matches on the same line.
- Dry runs validate arguments, hashes, replacement counts and resulting text encoding without writing.
- Dry runs report current and proposed SHA-256 hashes and bounded before/after previews.
- Identical resulting bytes do not trigger an unnecessary file rewrite.
- Existing encoding, BOM, line endings and final-newline conventions are preserved through the shared file utilities.

### Whitespace-insensitive matching

Use whitespaceInsensitive=true explicitly.

Matching is case-sensitive and operates on complete lines. Leading and trailing spaces/tabs are ignored, and consecutive horizontal spaces/tabs are treated as equivalent to a single space.

Line boundaries remain significant. Old content cannot end with a line terminator or consist only of whitespace.

Multiple candidates, including overlapping candidates, are rejected even when count=1.

Preview with dryRun=true, inspect the matched content, and then apply with expected=1 and expectedHash set to the current SHA-256 reported by the preview.

The hash guard ties the write to the previewed file revision. The tool does not store preview sessions or prove that a previous preview was executed.

Replacement content is literal. Its indentation is supplied explicitly rather than inferred.

### Regex decision

Regex replacement is deferred. Literal replacement and explicit whole-line whitespace matching cover the native editing workflow with fewer ambiguous cases. PowerShell remains available for complex regex transformations. No implicit regex or fuzzy fallback is supported.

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