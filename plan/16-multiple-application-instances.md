# 16 - Multiple application instances

Status: Pending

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