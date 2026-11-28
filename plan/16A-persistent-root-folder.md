# 16A - Persistent root folder

Status: Complete

Implemented persistent root selection, canonical directory validation, atomic persistence, startup fallback and CLI startup overrides.

Verification: eight automated root configuration tests passed. Selecting a root and reopening the application successfully restored the selected directory.

Dependencies: None. Complete before Task 16.

## Objective

Remember the selected project root across application restarts.

## Persistence

- Store the last successfully selected root directory.
- Persist the setting immediately after a successful root change.
- Restore the saved directory when the application starts.
- Use the Electron application user-data directory rather than the selected repository.
- Do not require a database or additional dependency.
- Keep persistence logic separate from UI rendering.
- Use atomic settings writes where practical.
- Handle missing, malformed or inaccessible settings gracefully.

## Startup behavior

- Validate that the saved directory still exists and is accessible.
- Restore the selected root and corresponding UI state.
- Ensure Agent, Shell and Git use the same restored root.
- If the saved root is unavailable, use the normal home-directory fallback.
- Notify the user of an unavailable saved directory without blocking startup.
- Do not overwrite a saved root merely because it is temporarily unavailable.
- Never automatically create a missing project directory.

## Multiple instance considerations

Coordinate with Task 16.

- Each running instance must retain its own active root.
- Changing one instance's root must not silently change another instance's active root.
- For shared startup preferences, the last successful explicit root selection wins.
- Avoid lost settings updates if additional preferences are introduced.

## Acceptance criteria

- Selecting a directory persists the root.
- Closing and reopening the application restores it.
- Changing the root persists the new selection.
- Cancelling the folder picker does not change the setting.
- Missing or invalid settings do not prevent startup.
- Deleted or inaccessible project directories fall back safely.
- Restored roots are used consistently by all execution modes.
- Unicode and space-containing paths work correctly.

## Verification and commit

Add automated persistence and validation tests.

Manually restart the application with different selected roots.

Run the complete regression suite.

Suggested commit: Persist selected project root across application restarts