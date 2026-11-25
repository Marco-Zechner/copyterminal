# read - Read a text file

## Purpose

Inspect exact file content and metadata before editing.

## Syntax

```text
~~:read path="src/main.js"
~~:read path="src/main.js" start=20 lines=50
```

## Arguments

- `path`: Required file path within the selected root.
- `start`: Zero-based starting line, default 0.
- `lines`: Number of lines to return. Omit to read the remainder.
- Both line arguments must be non-negative safe integers.

## Behavior

Returns SHA-256 of the original bytes, byte count, total logical lines, encoding, BOM information, line endings, final-newline status and selected text.

An empty file has zero logical lines. A final line terminator does not create an additional logical line. Reading beyond EOF returns an empty selection.

Use the returned SHA-256 as `expectedHash` in subsequent guarded modifications.

## Limitations and errors

Supports valid UTF-8, UTF-8 BOM and BOM-marked UTF-16 LE/BE. Mixed line endings can be inspected but cannot be automatically edited.

Binary data, NUL-containing text, invalid encodings, missing files, directories, alternate data streams, symlinks/junctions and paths outside the root are rejected.

Displayed content uses CRLF separators; inspect metadata for original line endings. Section output limits may omit part of the displayed content.