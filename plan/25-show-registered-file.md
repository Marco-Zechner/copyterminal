# Task 25 - Show registered file in native file manager

Status: Implemented and verified on Windows and WSL Linux. Prepared for v1.0.1. Native Fedora reveal acceptance remains pending.
Recorded: 2026-12-04.

UI refinement: Show file is green when enabled. Copy file and Show file use compact labels; file details remain available in their tooltips.

## Motivation

Native Fedora testing reportedly confirmed that file clipboard copying works on Linux. However, pasting registered files into the ChatGPT interface under Wayland was unsuccessful. Drag-and-drop from the file manager works.

The exact cause of the receiving application's clipboard behavior has not been established.

Provide an alternative transfer workflow without replacing the existing native file clipboard implementation.

## Requirements

- Add a Show file button immediately beside Copy file.
- Reveal the currently registered file in the native file manager.
- Attempt to select the file where supported by the desktop environment.
- Do not open or execute the registered file itself.
- Use the existing retained file registration and History ownership model.
- Apply existing authorization and file-reference validation safeguards.
- Do not accept arbitrary renderer-supplied filesystem paths.
- Handle missing, modified, unauthorized and evicted file references safely.
- Preserve existing execution locking and asynchronous operation safeguards.
- Report native reveal failures without losing the registration.
- Preserve the existing Copy and Copy file operations.
- Support Windows and Linux.

## Implementation direction

Investigate Electron shell.showItemInFolder for native file reveal.

Reuse the existing file registration service, main-process IPC authorization and renderer registration state.

Avoid creating a second independent file registration system.

Do not attempt to fix Wayland clipboard interoperability as part of this task.

The native file manager may open the containing directory without selecting the individual file on desktop environments that do not support selection.

## Verification

- [x] Inspect existing file registration and clipboard infrastructure.
- [x] Add guarded native file reveal operation.
- [x] Add restricted IPC and preload interface.
- [x] Add Show file button beside Copy file.
- [x] Verify correct behavior after loading History.
- [x] Verify unavailable and invalid file registrations.
- [x] Verify stale asynchronous operations cannot affect newer output.
- [x] Verify existing text and file clipboard behavior remains unchanged.
- [x] Verify Windows Explorer reveal.
- [ ] Verify Linux native file manager reveal.
- [x] Verify file transfer into the receiving ChatGPT interface on Windows.
- [x] Update user-facing documentation.
- [x] Verify compact button labels and green Show file styling.
- [x] Verify toolbar accessibility at narrow window widths.
- [x] Complete Windows regression suite.
- [x] Complete Linux regression for the updated implementation.
- [ ] Verify Show file and drag-and-drop on native Fedora.
- [x] Review changes and obtain explicit commit authorization.

## Verification results - 2026-12-04

Windows:

- Targeted backend regression: 52 passed, 0 failed.
- Workspace browser regression: 96 scenarios passed.
- Interaction popup and toolbar regression: 46 scenarios passed.
- Complete regression: 2022 tests, 1964 passed, 58 skipped, 0 failed, 0 cancelled.
- Full regression duration: 84.5 seconds.
- Manual Windows Explorer reveal and file transfer confirmed by the user.
- Git diff whitespace validation passed.

The browser fixtures emit some missing-handler diagnostics. Both browser regression processes nevertheless completed successfully.

WSL Linux:

- Complete regression: 2022 tests, 1912 passed, 110 skipped, 0 failed, 0 cancelled.
- Full regression duration: 84.0 seconds.
- Tested the v1.0.1 source in an isolated native Linux filesystem checkout.
- Node.js 22.21.1, Electron 45.4.1 and Bash 5.2.32.
- Existing Linux dependencies were reused after verifying that dependency definitions had not changed.
- All 18 synchronized source and documentation files remained byte-identical to their Windows counterparts after testing.
- No changes to the existing Linux development checkout were required.

The Windows regression preceded the package version increment; the Linux regression included the increment to 1.0.1.

Native Fedora acceptance of the new Show file operation remains pending. Earlier reported clipboard behavior does not establish a defect in Wayland itself.

The user authorized two commits and publication of v1.0.1. Task 24 remains planned, not implemented.

No change to the Agent invocation protocol is required.

## Scope

This is an independent usability improvement and may be implemented before Task 24.

No new Agent invocation is required. Show file is an explicit user-operated action.