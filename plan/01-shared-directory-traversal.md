# 01 - Shared directory traversal and ignore rules

Status: Completed

Source: raw.txt sections 3.1, 3.3, 3.4 and 11.

Dependencies: None.

## Objective

Establish a single shared directory walker for tree and search with consistent Git-compatible ignore behavior.

## Implementation

- Inspect agent/tools/directory-utils.js and existing ignore infrastructure.
- Reuse the existing Git-compatible ignore library.
- Support applicable nested .gitignore files.
- Support negation, directory-only patterns, root-relative patterns, wildcards, double-star patterns and escaped characters.
- Respect excluded parent directories according to Git semantics.
- Exclude .git directories by default.
- Do not hardcode node_modules, bin, obj, dist, build or hidden-file exclusions.
- Do not apply Git global excludes or .git/info/exclude.
- Load default.gitignore as root-level default rules.
- Preserve normal project and nested ignore precedence.
- Make ordering deterministic.
- Never follow symbolic links.
- Keep explicitly requested root paths accessible.
- Centralize filtering, depth limits and scan accounting.

## all=true

- Disable project and global ignore rules.
- Include .git directories and .gitignore files.
- Preserve all traversal and resource limits.

## Acceptance criteria

- Tree and search discover the same eligible paths.
- Nested ignore rules and negation behave correctly.
- Explicitly selected ignored roots remain accessible.
- all=true bypasses filtering without bypassing limits.
- Symbolic links are not followed.
- Existing traversal behavior does not regress.

## Verification and commit

Add fixture-based traversal and ignore tests.

Run the existing Agent regression suite.

Review the diff and commit.

Suggested commit: Centralize directory traversal and Git-compatible ignore handling