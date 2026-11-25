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

Directories and files are displayed hierarchically, with file sizes. A matching directory includes its descendants within the active limits. Ancestors of matching entries are displayed to preserve context.

Traversal respects the global default.gitignore, applicable project .gitignore rules and .git exclusions. Explicitly selected traversal roots can be inspected even when excluded from ordinary traversal.

## Limitations and errors

Does not follow symbolic links or junctions. A selected final link may be reported without following it. Intermediate links and paths outside the selected root are rejected.

Traversal is capped at 50,000 scanned entries. Depth, entry, scan and unreadable-directory notices indicate possible omissions.

`all=true` does not disable safety or resource limits.

Missing paths, invalid numeric arguments, invalid regular expressions and unsupported filesystem targets fail. No matches is a successful result, not an error.