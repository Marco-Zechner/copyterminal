# delete - Delete one file

## Purpose

Remove a specifically identified file, optionally guarded by its known content.

## Syntax

```text
~~:delete path="obsolete.txt" has-lines=50
~~:delete path="obsolete.txt" expectedHash="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
```

The illustrated hash is a placeholder. Use the actual hash returned by inspection.

## Arguments

- `path`: Required existing regular file.
- `has-lines`: Optional expected logical line count, a non-negative safe integer.
- `expectedHash`: Optional original 64-character hexadecimal SHA-256.

## Behavior

Checks the requested guards against the original file, then rechecks its bytes immediately before deletion.

Supports deleting binary files when has-lines is omitted.

The line-count guard requires a supported text encoding and counts logical lines using the same convention as read.

## Limitations and errors

Permanent file deletion, not a recycle-bin operation. No recursive deletion, directories, wildcards or multiple targets.

Rejects symlinks/junctions, alternate data streams, missing files and paths outside the root.

Guard mismatches and unsupported encodings for the line-count check fail without deleting the file.

Inspect the target first and use a real expectedHash when available. Successful deletions are not rolled back if a later tool fails.