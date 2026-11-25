# 16B - Controlled root management

Status: Pending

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

Suggested commit: Add controlled execution root verification and switching