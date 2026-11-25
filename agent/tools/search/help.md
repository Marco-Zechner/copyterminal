# search - Search file contents

## Purpose

Locate matching lines and relevant source context within a project.

## Syntax

```text
~~:search path="src" query="TODO" linesAround=3
~~:search path="." query="function\\s+run" regex=true caseSensitive=true
```

## Arguments

- `path`: Required file or directory within the selected root.
- `query`: Required nonempty search string.
- `regex`: Default false. True interprets query as a JavaScript regular expression.
- `caseSensitive`: Default false.
- `linesAround`: Non-negative integer, default 0.
- `maxEntries`: Positive integer, default 40 matching lines.
- `maxFiles`: Positive integer, default 500 files visited during traversal.
- `depth`: Non-negative integer, default 8.
- `all`: Default false. True bypasses ignore filtering.

## Behavior

Searches individual lines, not multiline expressions. Each matching line counts once, regardless of how many occurrences it contains.

Returns relative filenames, one-based matching line numbers, optional surrounding lines and a summary. Matching lines are marked with `>`.

Traversal shares tree's ignore rules, root containment, link restrictions and 50,000-entry scan cap.

## Limitations and errors

Files larger than 5 MiB and files containing NUL bytes within the first 8192 bytes are skipped. Content is decoded as UTF-8; this is not a general encoding detector.

Depth, file, match and scan limits may make results incomplete. Unreadable files and directories are reported. Increase limits or narrow the search before concluding that something does not exist.

Missing paths, empty queries, invalid regular expressions and invalid numeric arguments fail. No matches is successful.

`all=true` does not bypass resource or link restrictions.