# 16 - Multiple application instances

Status: Implemented; remaining acceptance checks pending.

Implemented independent Electron processes, isolated Chromium profiles, shared persistent root preferences, concurrent configuration protection, detached CLI launching and improved process cancellation.

Verification: two application instances executed simultaneously with independent roots. Stopping either execution did not interrupt the other instance. Repeated cancellation and subsequent execution succeeded. Combined automated regression tests passed.

Remaining follow-up:
- Recover stale configuration locks safely after unexpected process termination.
- Improve temporary Electron profile cleanup.
- Verify concurrent menu settings changes across actual application instances.
- Verify closing an instance during an active execution.
- Improve process-tree containment when Windows refuses to terminate descendants.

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

Suggested commit: Support isolated concurrent CopyTerminal instances