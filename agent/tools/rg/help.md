# rg - Search files with native ripgrep

## Purpose

Search a required filesystem target using ripgrep without the ambiguous stdin behavior of an ordinary interactive shell invocation.

## Syntax

    ~~:rg path="." pattern="class Mesh|struct Mesh" context=6
    ~~:rg path="src" pattern="SetVerticesPC" globs='["*.h","*.cpp"]'
    ~~:rg path="README.md" pattern="TODO" caseSensitive=false fixedStrings=true

## Arguments

- `path`: Required nonempty path to a regular file or directory within the selected Agent root. Use "." to search the current root.
- `pattern`: Required nonempty single-line regular expression. Whitespace-only patterns are permitted.
- `context`: Integer from 0 to 1000, default 0. Surrounding lines before and after each match.
- `globs`: Optional JSON array of nonempty single-line strings. For example, '["*.h","*.cpp","!generated/**"]'.
- `caseSensitive`: Boolean, default true.
- `fixedStrings`: Boolean, default false. Treat the pattern literally.
- `hidden`: Boolean, default false. Include hidden paths subject to ripgrep's remaining ignore rules.
- `noIgnore`: Boolean, default false. Disable ripgrep's ignore filtering.

Unknown arguments are rejected. Boolean values must be true or false. Path, pattern and glob values cannot contain physical line breaks or NUL characters.

## Behavior

Ripgrep is launched directly as a native executable, not through a shell. Arguments are passed individually without shell interpolation.

The path is always explicit. Standard input is unavailable, including under the Auto input policy. The stdin target "-" is not supported.

External ripgrep configuration is disabled. Results are streamed as UTF-8 with filenames and line numbers. Color is disabled.

Ripgrep exit code 0 means matches were found. Exit code 1 means no matches and is a successful tool result. Other exits fail the tool. The native exit code remains visible in the output.

Section deadlines and run cancellation use the shared process lifecycle. Execution waits for cancellation and process settlement before proceeding.

The tool is classified as read-only for repository tracking and is available in Agent Raw, Tools and Grid views. It is not available in Hotfix.

## Requirements

Ripgrep must be installed and discoverable through an absolute directory on the application's PATH. Relative PATH entries are ignored. CopyTerminal does not install ripgrep automatically.

Restart CopyTerminal after changing the installed executable or PATH.

## Limitations and errors

The selected target must exist within the current root. Symbolic links and junctions in the selected path, alternate data streams and non-file targets are rejected. Ripgrep's default recursive traversal does not follow symbolic links.

The tool is not an operating-system filesystem sandbox. Path validation does not eliminate filesystem races.

Ripgrep uses its own regex engine and native ignore rules. Its behavior differs from the built-in search tool, including handling of hidden files, ignore rules, file sizes and traversal limits. It does not load CopyTerminal's default.gitignore.

Section output settings control Processed output, not how much work ripgrep performs. Raw output is retained. Narrow the search path or set a finite section timeout for potentially expensive searches.

For intentional stdin searches or unsupported native ripgrep options, use pwsh on Windows or bash on Linux with an explicit input source or filesystem path.

Missing executables, invalid regular expressions, unreadable targets and invalid arguments are reported as failures.