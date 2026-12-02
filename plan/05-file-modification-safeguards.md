# 05 - File modification safeguards

Status: Completed

Source: raw.txt section 7.

Dependencies: 04.

## Objective

Prevent accidental edits based on outdated file contents and improve write reliability.

## Shared file utilities

Centralize:

- Path resolution.
- SHA-256 hashing of actual file bytes.
- Encoding and BOM handling.
- Line splitting and counting.
- Line-ending preservation.
- Final-newline handling.
- Atomic file replacement.
- Temporary-file cleanup.

Define consistent line-count semantics, including empty files and final newlines.

## Expected hash

Add optional expectedHash to:

- write when overwriting
- delete
- replace
- overwrite-lines

The future patch tool must reuse the same implementation.

Read must report the SHA-256 hash of the complete file, even for partial line reads.

Validate the hash immediately before modification.

Reject mismatches without modifying the target.

Do not claim hash validation provides a complete filesystem transaction or eliminates all concurrent-edit races.

## Overwrite-lines

- Preserve the existing startsWith validation.
- Add optional exact expected original range content.
- Reject range mismatches before writing.
- Document the payload syntax and zero-based indexing.

## Atomic modifications

- Prepare the complete new content.
- Write a temporary file in the target directory.
- Replace the original atomically where supported.
- Clean up temporary files after success or failure.
- Preserve existing supported encoding, BOM, line endings and final-newline behavior.
- Reject unsupported encodings rather than silently corrupting files.
- Preserve new-file overwrite protection.

## Implemented conventions

- SHA-256 hashes are calculated from the complete original bytes, including any BOM.
- expectedHash accepts exactly 64 hexadecimal characters.
- A hash mismatch prevents modification.
- expectedHash on write requires an existing target and overwrite=true.
- Empty text files contain zero lines.
- A final line terminator does not create an additional line.
- Read start and overwrite-lines start/endExclude are zero-based.
- Overwrite-lines rejects ranges extending past the file instead of clamping them.
- Supported text encodings are UTF-8 with or without BOM and UTF-16 LE/BE with BOM.
- Mixed line endings can be read but are rejected for automatic modifications.
- Existing symbolic links and junctions are not followed.
- Existing supported text formatting is preserved during modifications.
- New files use UTF-8 without an added BOM.
- New-file publication uses hard links to provide atomic no-overwrite behavior.
- Atomic replacement and hash checks reduce race windows but are not complete filesystem transactions.
- Task 18 adds bounded retries for Windows EPERM, EBUSY and EACCES rename failures when replacing existing files.
- At most five publication attempts are made, with retry delays of 10, 25, 50 and 100 milliseconds.
- Every attempt repeats destination path inspection and original-byte hash verification. Cancellation checkpoints surround retry delays and publication.
- Persistent failures preserve the original destination and use existing temporary-file cleanup. No destination deletion fallback is introduced.
- New-file hard-link publication is unchanged.
- Retry waiting is synchronous and may temporarily delay processing incoming UI events. The scheduled additional waiting is bounded to 185 milliseconds, excluding filesystem and scheduling overhead.

### Exact range payload

For overwrite-lines, expectedRange=true requires two fenced payload blocks.

The first block contains the expected original range. The second block contains the replacement content.

Without expectedRange=true, only the replacement block is required.

The expected content is compared literally, including indentation and whitespace, after normalizing line terminators. The range boundaries identify the number of original lines.

An empty expected block can be used to validate an empty insertion range or a selected blank line.

## Renderer

Expose the new safeguards in the affected rendered tool forms.

Preserve existing raw source round-trip behavior.

## Acceptance criteria

- Hash mismatches leave files unchanged.
- Incorrect expected ranges leave files unchanged.
- Failed writes do not leave partially modified files.
- File characteristics are preserved.
- Read, delete and overwrite-lines agree on line counts.

## Verification and commit

Test LF, CRLF, BOM, empty files, final newlines and simulated write failures.

Run regression tests, review the diff and commit.

Suggested commit: Add hash guards and atomic file modification utilities