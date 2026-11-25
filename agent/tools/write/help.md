# write - Create or overwrite a text file

## Purpose

Create a new file or deliberately replace an existing file's entire content.

## Syntax

```text
~~:write path="src/example.js" overwrite=false
```
```javascript
console.log("Hello");
```

The invocation requires exactly one fenced content block. In copied batches, use an outer fence longer than the payload fence.

## Arguments

- `path`: Required target file within the selected root.
- `overwrite`: Boolean, default false.
- `expectedHash`: Optional 64-character hexadecimal SHA-256. Requires overwrite=true and an existing file.

## Behavior

Creates missing parent directories. Existing files are protected unless overwrite=true.

New files use UTF-8 without BOM. Existing supported text files retain encoding, BOM, uniform line endings and final-newline behavior when possible. Empty content remains empty.

One final physical newline separating the payload from its closing fence is removed by the parser.

The file is published atomically, with safeguards against unexpected destination creation or changes to the inspected original.

Returns line and character counts and the resulting SHA-256.

## Limitations and errors

Does not append. Cannot write binary data, NUL-containing text or invalid Unicode.

Existing unsupported encodings and mixed line endings are rejected. Paths outside the root, symlinks/junctions, alternate data streams, directories, invalid fences, overwrite violations and hash mismatches fail.

Atomic publication protects individual writes, not an entire batch. Earlier successful tools are not rolled back.