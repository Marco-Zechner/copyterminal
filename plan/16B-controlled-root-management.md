# 16B - Controlled root management

Status: Complete

Dependencies: 07, 08, 13, 14, 16A, 16.

## Objective

Allow Agent batches to verify and switch execution roots without requiring manual folder selection between individual operations.

## New tools

- ~~:verify-root "absolute path"
- ~~:switch-root "absolute path"
- ~~:allowed-roots

Support quoted absolute Windows paths, including paths containing spaces.

## Verify root

- Verify that the active execution root matches the requested directory.
- Compare normalized canonical directory identities rather than raw path strings.
- Account for Windows path casing, separators and trailing separators.
- Report the expected and actual root when verification fails.
- Abort all remaining operations on mismatch, regardless of section error policy.
- Do not modify the active root or grant permissions.

## Switch root

- Accept only existing, authorized absolute directory paths.
- Change the active root for subsequent operations in the same batch.
- Update the visible application root after a successful switch.
- Allow switching into authorized descendants and back to their authorized parent.
- Resolve paths canonically before checking authorization.
- Reject sibling-prefix tricks, traversal escapes and junction or symlink escapes outside authorized directories.
- Leave the previous root unchanged on failure.
- Abort all remaining operations on failure, regardless of section error policy.
- Report the previous and new roots clearly.
- Apply the new root consistently to file tools, Git, PowerShell, Exec and other root-dependent operations.
- Reevaluate root-dependent ignore rules and path resolution after switching.
- Record root transitions in execution history.

## Allowed roots

- Provide a global persistent Allowed roots list in the application Menu.
- Allow the user to add and remove directories manually.
- Authorize configured directories and their canonical descendants.
- Automatically grant temporary authorization when the user manually selects a root folder.
- Scope temporary authorization to the current application instance and session.
- Do not persist temporary grants across restarts.
- Keep temporary and permanent authorizations distinguishable.
- Allow temporary grants to be inspected and revoked through the Menu.
- Do not allow Agent tools to grant additional root permissions.
- Do not silently authorize arbitrary parents, siblings or unrelated directories.

## List authorized roots

- Report the current active root.
- Report permanently configured roots.
- Report temporarily authorized roots.
- Indicate that canonical descendants of authorized roots are permitted.
- Do not modify authorization state.

## Persistence and multiple instances

- Coordinate permanent authorization storage with Tasks 16A and 16.
- Preserve unrelated application settings.
- Keep temporary grants and active execution roots isolated between application instances.
- Define safe behavior when authorization is revoked during a run.
- Ensure a restored root does not silently create a new temporary grant.

## Safety boundaries

- Treat root authorization as protection against accidental root switching.
- Do not describe it as a filesystem sandbox: PowerShell, Git and Exec retain their existing capabilities.
- Do not let a failed assertion or root switch be bypassed by section continuation policies.
- Do not silently fall back to the home directory or previous root after a failed switch.
- Validate authorization before changing any execution state.

## Verification

- Verify matching and mismatching active roots.
- Verify switching between two explicitly authorized directories.
- Verify switching into a subdirectory and back.
- Verify rejection of unauthorized parents and siblings.
- Verify rejection of nonexistent directories and junction escapes.
- Verify that failed root checks prevent all subsequent tool execution.
- Verify temporary grants, permanent grants and restart behavior.
- Verify instance isolation.
- Verify that each subsequent tool uses the newly selected root.
- Verify visible root updates and history recording.
- Add parser, execution, persistence and Electron integration tests.

Update tool help, protocol documentation and plan/SystemPrompt.txt.

Verify the SystemPrompt character limit and notify the user to install the updated prompt.

## Implementation decisions

- Permanent authorizations use a separate allowed-roots.json file in the shared application data directory.
- Permanent updates use existing recoverable configuration locks and atomic replacement.
- Temporary authorization and active root state belong to the current instance.
- Manual root selection through Browse, Enter, focus departure or Run persists the startup preference and grants temporary authorization only after validation and persistence succeed.
- Editing the root field does not authorize intermediate paths. Execution preparation waits for pending manual selection to settle.
- Agent transitions update the active instance root without persisting it or granting access.
- Permanent and temporary grants may overlap and are revoked independently.
- Configuration corruption fails closed.
- The active root field and Browse control are locked during execution; permission revocation remains available.
- Raw, Tools and Grid preserve literal positional paths and existing source formatting.
- Root transitions retain section/tool identity and are displayed in History.
- History loading does not restore historical roots or permissions.
- Multi-root Git tracking counts each distinct visited repository once per accepted batch. Initial Agent repository observation precedes tool execution, and new repository observation precedes subsequent tools after a switch.
- Read-only Git tracking classification applies to the entire batch.

## Limitations

- Root authorization is not a filesystem sandbox and does not defend against hostile concurrent filesystem modifications.
- PowerShell, Git and Exec retain their existing capabilities.
- Windows device namespace paths are not supported.
- Unavailable or redirected grants remain visible but inactive.
- Permanent authorization configuration lock contention can require retrying an operation.
- Permission lists refresh on opening, focus, root changes and explicit reload, rather than continuously synchronizing all open instances.
- Revocation affects later switches rather than interrupting current operations.
- Git tracking can introduce a short delay before execution and after switching roots.
- Repositories created during execution do not receive retroactive run-start increments.

## Automated verification completed

- 24 authorization tests.
- 23 root tool parsing and execution tests.
- 10 root session tests.
- 9 permission action tests.
- 8 positional source serialization tests.
- 11 multi-root Git tracking tests.
- 2 root syntax highlighting tests.
- 32 actual Electron workspace integration checks, including explicit manual root selection.
- Existing parser, configuration, execution, timeout, History and highlighting regression tests passed.

## Manual application acceptance

- Successful root verification and authorization inspection in the restarted application.
- Switching between two authorized Git repositories and returning from an authorized descendant.
- File tools, Git and PowerShell correctly used the switched execution root.
- A batch visiting two repositories counted one execution cycle per repository.
- Unauthorized switching aborted the entire batch despite error=continue-next-tool.
- Incorrect root verification aborted the entire batch despite error=skip-section.
- The visible active root followed successful execution transitions.
- Restart restored the last manually selected root rather than the final Agent-selected root.
- Temporary permissions expired on restart.
- Permanent permissions survived restart.
- Revocation prevented subsequent switches, including switches to the currently active root.
- Manual root entry was improved to commit on Enter or focus departure without requiring execution.
- The user accepted the manual root selection improvement.
- History restoration and root transition recording passed automated Electron integration tests.

## Final verification

- Full regression suite passed before committing.
- SystemPrompt verified at 7,928 physical characters and 7,830 normalized characters.
- Updated SystemPrompt delivered to the user.
- Existing browser harness warnings about unregistered mock IPC handlers do not prevent successful workspace verification.
- Git diff validation passed.

Suggested commit: Add controlled execution root verification and switching