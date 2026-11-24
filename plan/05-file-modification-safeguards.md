# 05 - File modification safeguards

Status: Pending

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