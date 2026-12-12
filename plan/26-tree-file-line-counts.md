# Task 26 - Tree file line counts

Status: Completed. Automated Windows and WSL Linux regression and native Windows acceptance passed.
Recorded: 2026-12-05.
Updated: 2026-12-12.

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

- [x] Add logical line counts to regular text file entries.
- [x] Preserve existing tree structure and metadata.
- [x] Verify empty files and files without a final newline.
- [x] Verify LF, CRLF and CR line endings.
- [x] Verify supported BOM and Unicode encodings.
- [x] Verify binary and invalid-encoding handling.
- [x] Verify large-file performance and bounded resource use.
- [x] Verify line counting does not change ignore or traversal behavior.
- [x] Verify Windows and Linux output consistency through automated regression.
- [x] Reuse the implementation for dynamic tool review inventories where practical.
- [x] Update authoritative tree Help and examples.

## Implementation and verification record

Implementation commit: 8886d30cf842442006505e7c867dcf6187bd7373.

Tree counts only displayed regular files after existing traversal and filtering decisions. It preserves file sizes, ordering, directory structure, regex matching and traversal limits.

The implementation shares the logical line counter with extension Review inventories and uses the existing strict text decoder. Tree supports UTF-8 with an optional BOM and BOM-marked UTF-16 LE/BE. Review retains its existing conservative UTF-8 classification policy and unchanged bundle fingerprint semantics.

Counting limits per invocation:

- 1 MiB maximum file content size.
- 16 MiB aggregate reserved content-reading budget, including an additional EOF/growth-check byte per attempted file.
- 4,096 eligible file inspection attempts.
- 64 KiB maximum individual read request.

Windows diagnostics exposed a device-identifier discrepancy between path and descriptor statistics and precision loss in ordinary numeric inode representations. Tree now uses BigInt filesystem metadata and permits the specific missing Windows path device identifier only when comparing a named path with its opened handle. Other identity comparisons remain strict.

Complete automated regression at the implementation commit:

- Windows: 2,572 tests, 2,508 passed, 64 skipped, zero failures or cancellations.
- WSL Linux: 2,572 tests, 2,460 passed, 112 skipped, zero failures or cancellations.
- Both platforms passed all 121 Electron workspace scenarios.
- Focused Windows line-count regression: 16 passed, one platform-specific skip.
- Focused Linux line-count and filesystem regression: all 21 passed.

Native Windows acceptance on 2026-12-12 confirmed that the restarted application loaded the new implementation. All 18 Agent operations succeeded. Tree and read agreed on 151 lines for tree/line-count.js, 33 for logical-line-count.js and 215 for tree/index.js. Directory listings, regex filtering, depth and entry limits, explicit-file filtering and authoritative Help behaved as expected.

## Limitations

Binary-like, unreadable, changing, oversized and budget-excluded files retain their entries but may report unavailable line counts. Text classification is conservative and does not identify every possible binary format.

The filesystem checks detect ordinary observed identity and metadata changes but do not constitute an atomic filesystem snapshot or security sandbox. Synchronous filesystem calls remain subject to operating-system delays.

Native Linux desktop acceptance remains separate from the successful WSL Linux automated regression.

Task 26 implementation and acceptance are complete.