# replace - Guarded literal text replacement

## Purpose

Modify targeted text without rewriting unrelated file content.

## Syntax

Use two fenced payload blocks: old content, then new content.

```text
~~:replace path="src/main.js" count=0 expected=1
```
```javascript
const enabled = false;
```
```javascript
const enabled = true;
```

## Arguments

- `path`: Required existing text file.
- `count`: Non-negative safe integer, default 1. Positive values select up to that many non-overlapping matches. Zero selects all.
- `expected`: Optional non-negative safe integer. The selected match count must equal this value.
- `expectedHash`: Optional SHA-256 of the original file bytes.
- `dryRun`: Boolean, default false. Preview without writing.
- `whitespaceInsensitive`: Boolean, default false.

## Exact matching

Matches literal text, case-sensitively, after normalizing line endings. No regex or fuzzy matching.

Prefer count=0 expected=1 when the old content must occur exactly once. With count=1 expected=1, additional occurrences beyond the first are not detected.

An empty old block is invalid. An empty new block deletes the selected text.

Zero matches fail unless expected=0. Count and hash mismatches leave the file unchanged.

## Whitespace-insensitive matching

Matches whole lines, ignoring leading/trailing horizontal whitespace and differences in runs of spaces or tabs. Preserves case and line boundaries.

The old block must contain non-whitespace text and must not end with a line terminator.

Multiple matching locations fail as ambiguous, regardless of count.

Preview first with dryRun=true. Applying a whitespace-insensitive replacement requires expected=1 and expectedHash matching the previewed source.

The replacement block itself is inserted literally; indentation is not inferred.

## Output and safeguards

Reports selected replacement count, original one-based match lines and SHA-256.

Dry runs include before/after previews and current/proposed hashes. Previews and location lists may be abbreviated.

Preserves supported encoding, BOM, uniform line endings and final-newline behavior. Writes atomically.

Existing-file replacement uses bounded Windows rename retries with repeated path, hash and cancellation checks. Persistent failures remain failures.

## Errors

Missing matches, ambiguous whitespace matches, unexpected counts, invalid arguments, unsupported file formats, unsafe paths and hash mismatches fail without applying the replacement.

A whitespace mismatch hint is diagnostic only; it does not apply a fuzzy edit.