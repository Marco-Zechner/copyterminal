# tree - List filesystem entries

## Purpose

Inspect project structure without dumping file contents.

## Syntax

```text
~~:tree path="." depth=3 maxEntries=150
~~:tree path="src" regex="\\.js$" depth=5
~~:tree path="." all=true
```

## Arguments

- `path`: Required file or directory within the selected root.
- `depth`: Non-negative integer, default 3. Depth 0 does not enumerate a directory's children.
- `maxEntries`: Positive integer, default 150. Limits displayed entries, including displayed ancestor directories.
- `regex`: Optional JavaScript regular expression matching relative paths. Case-sensitive.
- `all`: Default false. True disables ignore filtering.

## Behavior

Directories and files are displayed hierarchically, with file sizes and logical line counts for countable regular text files. A matching directory includes its descendants within the active limits. Ancestors of matching entries are displayed to preserve context.

Line counts use the same LF, CRLF and CR separator semantics as read. An empty text file has zero lines, an unterminated final line counts, and a final line terminator does not add another empty line.

UTF-8, including an optional BOM, and BOM-marked UTF-16 LE/BE are supported. Binary-like control characters, NUL characters, invalid encodings, unsupported formats and unreadable or changing files may make the line count unavailable.

Example output:

    FILE "config.js" (5.9 KB, 203 lines)
    FILE "empty.txt" (0 B, 0 lines)
    FILE "image.png" (42.5 KB, lines unavailable)

Only displayed regular files are considered for line counting. Counting is bounded to 1 MiB of content per file, a shared 16 MiB read budget and 4,096 eligible file inspection attempts per invocation. The read budget includes one reserved EOF/growth-check byte per attempted file. Skipped or unsuccessful counting does not remove a file entry or fail the tree operation. Section cancellation and deadlines still apply.

Traversal respects the global default.gitignore, applicable project .gitignore rules and .git exclusions. Explicitly selected traversal roots can be inspected even when excluded from ordinary traversal.

## Limitations and errors

Does not follow symbolic links or junctions. A selected final link may be reported without following it. Intermediate links and paths outside the selected root are rejected.

Traversal is capped at 50,000 scanned entries. Depth, entry, scan and unreadable-directory notices indicate possible omissions.

`all=true` does not disable safety or resource limits.

Missing paths, invalid numeric arguments, invalid regular expressions and unsupported filesystem targets fail. No matches is a successful result, not an error.