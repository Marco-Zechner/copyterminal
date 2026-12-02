# 19 - File clipboard and attachment transfer

Status: Pending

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

Suggested commit: Add native file clipboard transfer for Agent artifacts