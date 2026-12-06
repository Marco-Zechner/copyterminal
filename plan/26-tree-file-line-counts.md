# Task 26 - Tree file line counts

Status: Planned.
Recorded: 2026-12-05.

## Motivation

The tree tool currently identifies files and reports their sizes, but not how many lines they contain.

Line counts make source inventories easier to understand and help estimate the size of a review before reading implementation files.

This is also useful for Task 24's dynamic tool review prompts, which should show every tool file and its line count.

## Requirements

- Show the logical line count for regular text files in tree output.
- Keep existing file names, sizes, directory structure and ordering.
- Use the same logical line semantics as the read tool.
- An empty file has zero logical lines.
- A final line terminator does not create an additional logical line.
- A nonempty final line without a line terminator still counts.
- Handle supported line endings consistently, including LF, CRLF and CR.
- Do not count directories.
- Clearly indicate when a file cannot be counted, such as binary content, invalid encoding or an unsupported file format.
- An uncountable file must not cause the entire tree operation to fail.
- Avoid loading arbitrarily large files into memory solely to count lines.
- Keep counting bounded and responsive for large directory trees.
- Preserve existing ignore rules, depth limits, entry limits, sorting and all=true behavior.
- Do not follow symlinks or junctions to calculate line counts.
- Reuse the line-counting implementation in other features where practical, especially Task 24 review inventories.

## Output direction

A regular text file could be represented as:

    FILE "config.js" (5.9 KB, 203 lines)

An uncountable file should clearly communicate that its line count is unavailable rather than displaying a misleading number.

Keep the output compact. Do not print file contents as part of tree.

## Acceptance

- [ ] Add logical line counts to regular text file entries.
- [ ] Preserve existing tree structure and metadata.
- [ ] Verify empty files and files without a final newline.
- [ ] Verify LF, CRLF and CR line endings.
- [ ] Verify supported BOM and Unicode encodings.
- [ ] Verify binary and invalid-encoding handling.
- [ ] Verify large-file performance and bounded resource use.
- [ ] Verify line counting does not change ignore or traversal behavior.
- [ ] Verify Windows and Linux output consistency.
- [ ] Reuse the implementation for dynamic tool review inventories where practical.
- [ ] Update authoritative tree Help and examples.