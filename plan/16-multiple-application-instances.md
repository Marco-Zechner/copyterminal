# 16 - Multiple application instances

Status: Complete

Implemented independent Electron processes, isolated Chromium profiles, shared persistent root preferences, concurrent configuration protection, detached CLI launching and improved process cancellation.

Verification: two application instances executed simultaneously with independent roots. Stopping either execution did not interrupt the other instance. Repeated cancellation and subsequent execution succeeded. Combined automated regression tests passed.

Completed reliability follow-up:
- Verified existing recoverable configuration locks through independent Node processes.
- Verified concurrent partial menu settings updates and global ignore revision conflicts.
- Introduced uniquely owned Electron profiles in a dedicated temporary directory.
- Added detached profile cleanup after normal application exit.
- Added conservative abandoned-profile recovery during subsequent application startup.
- Implemented graceful shutdown that waits for active execution cancellation and finalization.
- Prevented new execution while application shutdown is pending.
- Restricted Stop requests to the owning renderer.
- Synchronized process-tree cancellation reporting with execution cleanup.
- Preserved process lifecycle warnings during Agent cancellation.
- Verified actual concurrent Electron instances through manual acceptance testing.

Source: raw.txt appendix about multiple instances.

Dependencies: None.

Coordinate with task 15 if implementing persistent repository counters.

## Objective

Allow multiple independent CopyTerminal instances to be open simultaneously.

## Investigation

- Inspect Electron startup and window lifecycle.
- Inspect existing single-instance restrictions, if any.
- Inspect main-process activeMode and activeSender state.
- Inspect module-level child process and active Agent state.
- Determine whether independent application processes or multiple windows within one process are preferable.

Do not remove execution guards without replacing them with correctly scoped state.

## Implementation

- Isolate selected roots and current runs per instance or window.
- Isolate Agent and Shell execution state.
- Route output only to the owning instance.
- Route Stop only to the corresponding execution.
- Keep history independent.
- Ensure closing one instance does not stop unrelated runs.
- Maintain unique temporary script directories.
- Handle concurrent access to shared configuration.
- Avoid lost updates in shared persistent settings.
- Document that simultaneous edits to the same project are not automatically serialized.

## Acceptance criteria

- Two instances can run commands simultaneously.
- Different roots remain independent.
- Stopping one run does not stop another.
- Output cannot leak between windows.
- Closing one instance leaves unrelated instances functional.
- Shared configuration remains valid.

## Verification and commit

Open two real application instances and execute overlapping long-running commands.

Test stop, close and simultaneous settings updates.

Run regression tests, review the diff and commit.

Suggested commit: Complete multi-instance lifecycle and shutdown reliability

## Lifecycle behavior

Each application instance owns an independent Electron process, Chromium profile, execution state and active root.

Shared persistent configuration uses atomic replacement and, where required, recoverable configuration locks. Menu settings patches preserve unrelated preferences. Global ignore changes reject stale revisions instead of overwriting newer edits.

Closing an instance during execution requests cancellation and waits for execution finalization. If cancellation has not completed within the 15-second grace period, the application remains open and displays a warning.

Temporary Chromium profiles are identified by their owning PID and a unique UUID. Detached cleanup waits for the main process to exit before attempting deletion. Subsequent startups recover abandoned managed profiles when their owners are definitely no longer running.

## Intentional limitations

- Windows process-tree termination remains best-effort. Detached descendants and insufficient permissions can prevent complete termination.
- Cancellation failure warnings do not imply that surviving descendants have been terminated.
- Native Windows Job Object containment is not implemented.
- Simultaneous edits to the same project are not automatically serialized.
- Shared preference changes are restored on subsequent startup; live synchronization of already-open Menu controls is not implemented.
- Configuration lock contention can require the user to retry saving.
- Reused live PIDs and ambiguous ownership are handled conservatively.
- Legacy temporary profiles without reliable ownership information are not automatically deleted.
- Launch log directories are retained independently of Chromium profile cleanup.

## Verification

- Five independent-process configuration integration tests passed.
- Ten instance profile lifecycle tests passed, including the actual Electron executable as a detached cleanup helper.
- Twelve application shutdown controller tests passed.
- Ten process-tree cancellation and Agent warning-delivery tests passed.
- Actual Windows descendant termination preserved an unrelated running process.
- All 28 Electron workspace integration checks passed.
- Manual simultaneous Shell and Agent execution, Stop isolation and application closure accepted by the user.
- Both manually launched application processes exited and their managed profiles were removed.
- Menu settings saved in one instance were restored after restarting another instance.
- Full regression suite passed before committing.