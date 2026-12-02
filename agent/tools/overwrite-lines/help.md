# overwrite-lines - Replace an exact line range

## Purpose

Insert, remove or replace logical lines using explicit zero-based coordinates.

## Syntax

```text
~~:overwrite-lines path="src/main.js" start=10 endExclude=12
```
```javascript
const updated = true;
```

For an exact original-content guard, supply two blocks:

```text
~~:overwrite-lines path="src/main.js" start=10 endExclude=11 expectedRange=true
```
```javascript
const updated = false;
```
```javascript
const updated = true;
```

## Arguments

- `path`: Required existing text file.
- `start`: Required non-negative safe integer.
- `endExclude`: Required safe integer greater than or equal to start.
- `startsWith`: Optional exact prefix of the original line at start.
- `expectedRange`: Boolean, default false.
- `expectedHash`: Optional original SHA-256.

## Behavior

The selected range is [start, endExclude). Both coordinates may equal the file's logical line count but cannot exceed it.

Equal coordinates insert lines without removing existing lines. Empty replacement content removes the selected range.

With expectedRange=true, the first payload block must equal the original selected lines after newline normalization. The second block is the replacement.

For guarded insertion, the expected original range is empty.

`startsWith` requires an existing line at start and therefore cannot guard an insertion beyond the last existing line.

Returns removed and inserted line counts and the resulting SHA-256.

## Limitations and errors

Preserves supported encoding, BOM, uniform line endings and final-newline behavior. Writes atomically.

Existing-file replacement uses bounded Windows rename retries with repeated path, hash and cancellation checks. Persistent failures remain failures.

Invalid ranges, missing or mismatched guards, hash mismatches, unsupported file formats and unsafe paths fail without modification.

A replacement that would introduce an unrepresentable trailing empty line into a file without a final newline is rejected.

Read the exact range before editing. Prefer expectedRange or expectedHash instead of relying solely on coordinates.