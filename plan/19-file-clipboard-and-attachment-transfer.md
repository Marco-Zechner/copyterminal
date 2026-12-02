# 19 - File clipboard and attachment transfer

Status: Completed (December 2, 2026)

Dependencies: 05, 07, 14, 16B, 18.

## Objective

Allow the coding assistant to collect files, optionally package them using existing PowerShell tools, and register an actual file for clipboard transfer to ChatGPT or another application.

The user must be able to copy the registered file using a dedicated Copy file button beside the existing output Copy button.

The registered file must be transferred through the native Windows clipboard as a file reference, rather than a textual path or encoded file contents.

## Example workflow

- The assistant identifies several screenshots or other relevant files.
- An ordinary Agent process tool creates a ZIP archive from those files.
- A dedicated Agent tool registers the completed archive.
- Copy file becomes highlighted and displays the available filename.
- The user clicks Copy file.
- The user pastes the file into a receiving application using Ctrl+V.

Ordinary Copy continues to copy the selected output text.

## Proposed Agent protocol

Introduce an explicit registration tool:

    ~~:copy-file path="artifacts/screenshots.zip"

The name and exact argument contract are provisional until implementation.

The tool registers an existing file for later copying. It does not automatically alter the system clipboard.

The tool must not infer file paths from arbitrary process output.

Archive creation remains the responsibility of existing PowerShell or other process tools.

Do not require ZIP files exclusively. Ordinary files should also be supported.

## Clipboard implementation

Investigate the Windows native file-drop clipboard format and a suitable Electron-compatible implementation.

Verify actual file clipboard semantics rather than merely copying a path into the clipboard.

Determine whether a native helper, existing platform API or additional dependency is required.

Avoid introducing native production dependencies unnecessarily.

Do not claim successful file transfer before the clipboard operation succeeds.

Test actual Ctrl+V behavior in the user's ChatGPT client. Receiving applications may not support all clipboard file formats.

## Verified native clipboard proof of concept

Completed December 2, 2026.

The installed Electron 45.4.1 runtime supports ClipboardItem and asynchronous clipboard.write and clipboard.read operations.

A separate Electron process with an isolated application profile successfully wrote a ZIP archive using a text/uri-list ClipboardItem constructed from its absolute file URL.

Clipboard readback returned the original file reference.

The user pasted the archive directly into ChatGPT using Ctrl+V. The received archive was inspected successfully.

Verification:

- Archive: copyterminal-clipboard-test.zip.
- Size: 186 bytes.
- Contained file: sample.txt.
- SHA-256: dbfab2b7ce4379b1c8fd3b715e44a30be9e30da055f4963fb14bff6b98a81a0b.
- Original and received archive hashes matched exactly.
- The archive contained only generated test data.
- All seven proof-of-concept batch operations succeeded.
- Repository files remained unchanged.

Use Electron's native clipboard API. No additional native helper or production dependency is required for the demonstrated workflow.

Receiving-application compatibility is established for the user's tested ChatGPT client, not every possible application.

Existing text clipboard handlers must also be reviewed for correct handling of the asynchronous Electron clipboard API.

## Registration lifecycle

Associate registered files with the original execution and working directory.

Prefer one clearly selected file per execution initially. Define repeated registration behavior explicitly.

If registration fails, report the failure through normal Agent tool results.

The Copy file button is disabled when no valid file is registered.

Show the registered filename, path and size where appropriate.

File registration must remain independent of Processed output budgets.

Determine how registered references appear in History and whether historical registration can be copied without rerunning the original command.

Historical paths are references, not retained file contents.

Do not copy missing, redirected or unexpectedly replaced files without validation.

Do not delete user files or temporary archives automatically without an explicit ownership and cleanup policy.

## Safety

Resolve relative paths against the working directory at registration time.

Respect existing root authorization and filesystem safety decisions.

Explicitly define how files outside the current authorized root, including temporary archives, can be registered.

Never silently expand root permissions.

Reject directories, nonexistent files and unsupported path types.

Revalidate file availability and identity at clipboard-copy time.

Clipboard changes require an explicit user action.

Do not automatically upload registered files to any external service.

## UI

Place Copy file next to the existing output Copy control.

Highlight Copy file when a registered file is ready.

Keep the filename and copy state visible.

Preserve responsive toolbar wrapping and existing text-copy behavior.

Show actionable errors if the clipboard operation fails or the registered file is no longer available.

## Verification

- Register and copy an existing ZIP archive.
- Register and copy a single image.
- Verify binary contents after pasting into a receiving application.
- Verify actual ChatGPT attachment behavior.
- Missing files and invalid paths fail safely.
- Files changed after registration are handled according to the defined validation policy.
- Root switching does not retarget previously registered paths.
- Multiple application instances do not share registration state.
- Clipboard contents change only on explicit Copy file.
- Ordinary Copy still copies text.
- Output limits do not remove registered-file availability.
- History references never grant additional filesystem permissions.
- Complete regression suite.

Update relevant tool Help, CLI documentation and SystemPrompt.

## Completed implementation

- Introduced copy-file with exactly one required nonempty path argument.
- Integrated registration into Agent parsing, execution, Help, Tools and Grid editing, and read-only Git tracking.
- Implemented native Windows file clipboard transfer using Electron ClipboardItem and text/uri-list.
- No additional native helper or production dependency was introduced.
- Registration uses asynchronous bounded-size reads, SHA-256 hashing and separate path and handle identity checks.
- Registrations remain bound to their original execution root and are delivered independently of textual output limits.
- The latest successful registration wins. Failed registrations preserve an earlier successful reference.
- Each application instance retains its own registrations within the five-run History lifecycle.
- History retains display metadata and opaque registration identifiers, not file contents or filesystem authorization capabilities.
- Clipboard copying requires explicit user action and validates current authorization, file identity and contents before publication.
- Missing, changed, replaced, redirected or unauthorized files are rejected.
- File and text clipboard operations are serialized, and asynchronous clipboard completion is awaited.
- Added the dedicated highlighted Copy file button, filename and path metadata, copying state and actionable error messages.
- Updated tool Help, CLI.md and SystemPrompt.

## Final verification

Completed December 2, 2026.

Manual acceptance:

- ZIP registration and native clipboard transfer into ChatGPT passed.
- ZIP extraction and SHA-256 verification passed.
- Corrected 132-byte PNG registration, Windows Explorer transfer and ChatGPT attachment passed.
- Received PNG SHA-256 matched the original exactly.
- The original invalid PNG fixture was identified as corrupt test data, not an application defect.
- Copying a deliberately modified registered file was rejected.
- Latest successful registration and zero-output-budget behavior passed.
- Loading historical registrations and copying historical ZIP files passed.
- Ordinary text copying remained functional.

Automated verification:

- 43 dedicated registration, clipboard and file-reference tests passed.
- Workspace browser integration passed all 38 checks, including six new clipboard-related checks.
- Complete regression rerun: 1333 passed, zero failed, zero skipped and zero cancelled.
- An earlier complete regression run passed 1332 tests and failed one existing detached Node profile-cleanup test.
- Three subsequent isolated instance-profile suite runs passed all 10 tests each.
- The complete regression rerun passed without modifying the profile-cleanup implementation or its tests.
- The intermittent profile-cleanup failure was not reproduced; its exact cause remains unconfirmed.
- Git diff whitespace validation passed.
- SystemPrompt contains 7910 characters after newline normalization, within the 8000-character limit.
- Generated smoke-test artifacts were removed using hash-guarded deletions.

## Remaining limitations

- Historical registrations retain references, not immutable file snapshots.
- Files can change after clipboard validation and before the receiving application consumes the reference.
- Receiving-application compatibility is established for Windows Explorer and the tested ChatGPT client, not every application.
- File registrations expire with History eviction or application restart.
- Registered user files are not automatically deleted.
- Reinvestigate the intermittent profile-cleanup failure if it recurs.

Suggested commit: Add native file clipboard transfer for Agent artifacts