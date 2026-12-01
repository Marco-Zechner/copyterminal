# 17C - Interactive process popup

Status: Complete

Dependencies: 17A, 17B.

## Objective

Expose the existing bidirectional process communication infrastructure through a nonmodal popup attached to the original execution.

## Architecture

- Main process owns input capabilities and interactive process sessions.
- Each process receives a unique session identifier across tools and runs.
- IPC operations validate sender ownership, session identity and process state.
- The popup receives a bounded transcript of original process output independently of Agent output budgets.
- Output snapshots are coalesced to avoid sending an IPC message for every native output chunk.
- Input is forwarded only following explicit user actions.
- Optional local input echo is retained in the interactive transcript only.
- Local echo is not automatically added to ordinary output or History.
- Programs may also echo their input themselves.
- Local echo can be disabled before sensitive input is entered.
- The initial popup is a nonmodal panel within the existing workspace.
- No separate Electron process, native dependency or terminal emulator is required.

## Initial activation

The start IPC supports an explicit nativeInteraction boolean.

Ordinary executions preserve immediate stdin closure and existing diagnostic behavior.

Interactive executions use the transport established in task 17B.

The initial UI will allow explicit activation before launch. Automatic prompt recognition and default activation policies belong to task 17D.

## Lifecycle

Hiding the popup does not close stdin, stop the process or change execution identity.

Explicit EOF closes input but retains output observation.

Natural process completion invalidates the session before subsequent Agent tools begin.

Stop execution cancels the entire Shell or Agent run. Individual interactive tool termination remains deferred to task 17E.

Existing section deadlines remain active.

## Acceptance

- Actual Shell and Agent native programs receive multiple input submissions.
- Partial prompts are visible even when Agent output limits suppress ordinary output.
- Input and EOF operations reject stale sessions and other senders.
- Closing input does not close the transcript.
- Hiding and reopening the popup preserves the current transcript.
- Natural exit disables interaction and permits the original run to continue.
- Stop cancels the original execution.
- Multiple application instances remain isolated.
- Ordinary executions and existing History behavior remain unchanged.

## Initial popup implementation

The renderer provides an Interactive checkbox and a separate Interaction button.

Activation is captured before execution preparation and cannot be changed through the checkbox while preparing or running.

Explicitly interactive processes automatically open the popup. Hiding the popup suppresses further automatic opening within the same run; the current transcript remains available through the Interaction button.

A completed process's final bounded transcript remains available until the next run starts. Successive process sessions replace that transcript and reset input state.

The popup uses line-oriented input with CRLF appended to each submission, including empty lines. It provides explicit EOF and whole-run Stop operations. Input is disabled while writes are pending.

The popup presents plain text, hides SGR color sequences in its display, and never interprets process output as HTML. It is not a terminal emulator.

The shared workspace Stop handler records cancellation consistently for the main and popup controls.

Late responses and events are checked against the current session identity.

The session backend passed 19 unit and actual-process integration tests, including independent observation of prompts under a zero processed-output budget. Existing interaction tests passed all 63 cases. Existing Electron workspace verification passed all 32 checks.

The isolated popup browser test uses production markup, CSS, controller and preload IPC with simulated backend responses. Actual application IPC acceptance remains required.

## Manual feedback and terminal-style improvements

Initial manual acceptance on December 1, 2026 confirmed successful calculator input in both Shell and Agent mode. Both executions returned exit code zero and continued the original scripts. The Agent batch also completed its subsequent echo tool.

The first calculator example omitted the readline output stream, so its prompts were not visible. The example must explicitly supply process.stdout.

The user requested a movable and resizable popup, visible submitted input, and input directly following the terminal prompt rather than a separate form row.

The revised popup supports inline line-oriented input, local echo with an optional masked input mode, header dragging and bottom-right resizing. Geometry is constrained to the available viewport and retained while the application remains open.

Locally echoed input is appended before forwarding the input to preserve its ordering relative to program output. Failed submissions are marked as failed. Local echo is separate from original process output and may duplicate output from programs that echo their own input.

The user also requested automatic interaction without the activation checkbox. Task 17D must address this requirement, including open-stdin policy, prompt recognition, manual fallback access, and preservation of ordinary execution behavior. The checkbox remains a temporary opt-in control during the popup implementation.

## Final verification

Completed December 1, 2026.

Automated verification:

- All 23 interaction session unit and actual-process integration tests passed.
- All 20 Electron popup browser checks passed.
- All 32 existing Electron workspace checks passed.
- All 63 existing process communication tests passed during integration.
- The complete regression suite passed.
- Git diff validation passed.

Manual verification using the restarted application:

- Shell and Agent calculator execution completed successfully.
- The original scripts continued after interactive native processes exited.
- Subsequent Agent tools executed normally.
- Inline input and locally echoed answers were visible in the terminal.
- Header dragging and bottom-right resizing worked.
- Completed terminal transcripts remained readable.

Real-world Python calculator comparison:

- Multiple interactive questions and repeated menu selection succeeded.
- Arithmetic results matched the external terminal.
- Unicode and special characters survived input and output.
- Partial stdout and stderr prompts were observable.
- Empty input was received correctly.
- Exit confirmation worked.
- PowerShell continued after Python exited.
- Python reported redirected streams rather than TTY handles, as expected.

Real-world pip comparison:

- A temporary isolated virtual environment was created.
- Colorama 0.4.6 was installed successfully.
- The real pip uninstall confirmation accepted interactive input.
- The package was removed and reinstalled.
- The final version verification succeeded in CopyTerminal.
- The external terminal encountered a native quotation issue consistent with legacy PowerShell argument handling.
- Both manual tests accepted the first uninstall prompt. Declining a confirmation was not independently verified.

## Remaining limitations and follow-up

The interactive terminal uses redirected streams and line-oriented input rather than full terminal emulation.

Interaction currently requires explicit activation before launch. The user requested automatic activation without requiring the checkbox; this is the primary objective of task 17D.

Local echo is confined to the popup. Ordinary Raw and Processed output retains actual process output, so prompts may appear concatenated when programs do not emit their own input or newline characters.

Task 17E should evaluate retaining the interactive transcript separately in History, including appropriate handling of sensitive input and the distinction between local echo and process output.

Individual tool termination and interactive timeout policy remain deferred.

The isolated Electron tests use real renderer/preload IPC with simulated backend responses. Production IPC was exercised through manual acceptance.

No new npm dependencies were introduced. Existing nonfatal mock IPC and Git line-ending warnings remain.

## Commit

Add process-scoped interactive execution popup