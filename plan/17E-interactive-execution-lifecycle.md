# 17E - Interactive execution lifecycle and regression testing

Status: Complete.

Dependencies: 17A, 17B, 17C, 17D.

## Objectives

- Preserve the original process and execution identity throughout interaction.
- Distinguish terminating an individual Agent tool from stopping the entire run.
- Support explicit, bounded suspension of cumulative section deadlines.
- Retain individual interaction transcripts in the existing in-memory History.
- Verify cancellation, shutdown, root ownership and multi-instance isolation.

## Individual tool termination

The existing whole-run Stop behavior remains available.

An additional scoped termination operation targets the currently attached Agent pwsh or exec process tree.

Termination is an interrupted tool outcome, not successful execution.

The Agent waits for process exit, termination settlement, stream drainage and temporary script cleanup before advancing.

The section error policy determines continuation:

- stop: skip remaining operations in the entire batch.
- skip-section: skip remaining operations in the current section.
- continue-next-tool: continue with the next tool.

Any explicitly terminated tool causes a nonzero final batch result, even if subsequent tools succeed.

Whole-run cancellation and section timeout retain precedence when they occur during termination settlement.

Termination must validate process identity and sender ownership. Stale sessions must never terminate a later process.

Shell has no subsequent Agent tool, so its existing whole-run Stop remains sufficient.

Process-tree termination remains subject to the existing Windows taskkill and descendant tracking limitations. Do not promise stronger isolation than the lifecycle implementation provides.

## Scoped termination implementation

Agent process tools expose a process-scoped termination capability. The batch processor validates active run, section, tool and cancellation state before accepting termination.

The original tool promise remains responsible for termination settlement and cleanup. An accepted request cannot be reported as successful execution, even if the underlying tool subsequently returns success.

Interaction sessions validate sender ownership, session identity and termination availability. Repeated and stale requests are rejected.

All 14 scoped termination tests passed, including actual PowerShell termination, all three section policies, whole-run Stop precedence and section timeout precedence. All 60 existing cancellation, interaction, timeout and shutdown regression tests also passed.

The first mock fixture incorrectly expected a string instead of the pwsh tool's script argument object. Correcting the fixture resolved all four initial test failures without changing production behavior.

The popup exposes separate Terminate tool and Stop run controls. Individual termination is unavailable in Shell mode. While termination is pending, further input and termination requests are disabled, but whole-run Stop remains available.

The completed terminal hides automatically and retains its final transcript. A subsequent process receives independent interaction state.

## Deadline suspension

Preserve cumulative section deadlines by default.

Automatic prompt detection and popup visibility alone must not suspend deadlines.

Investigate an explicit user-controlled suspension of the current section deadline during active interaction, with a separate bounded interaction duration.

Preserve remaining section time and resume the deadline when suspension ends or the process finishes. Prevent repeated suspension from creating an unlimited extension.

All timing decisions must use the backend monotonic clock.

## Deadline implementation

Each Agent section owns a monotonic deadline clock. Unlimited sections cannot be paused.

Finite sections have a cumulative suspension allowance of 900,000 milliseconds (15 minutes). This is an application policy rather than an Agent directive argument.

An explicit pause freezes the remaining execution time and consumes the suspension allowance. Explicit resumption preserves unused allowance. Repeated pause requests do not reset it.

When the allowance is exhausted, the original deadline automatically resumes. Delayed timer callbacks and event-loop stalls cannot extend the suspension beyond its allowance.

Pause and resume capabilities are scoped to the currently active Agent process. Expired deadlines, terminated tools and stale process identities cannot acquire a new suspension.

Tool completion, scoped termination and EOF submission resume the deadline. Subsequent tools inherit the remaining execution time and unused allowance, never a paused state. An EOF submission that subsequently fails does not restore the pause.

Whole-run Stop remains effective regardless of suspension state.

The backend deadline clock does not suspend execution itself, process-tree cancellation or application shutdown. Only the cumulative section timeout countdown is affected.

The deadline implementation passed all 27 deterministic and Agent scheduling tests, together with all 67 existing interaction and cancellation regressions.

Session IPC exposes deadline-state, pause-deadline and resume-deadline operations. Requests are scoped to the owning sender and active interaction identity. Unlimited sections and closed input cannot acquire suspension.

Unexpected stdin closure and session completion release an outstanding suspension. Tool-level cleanup remains the fallback if the session has already become invalid.

The renderer displays backend-reported remaining execution time and suspension allowance. Lightweight deadline-state requests refresh the visible countdown every 500 milliseconds without transferring the transcript.

Explicit actions supersede outstanding deadline reads. Late responses are rejected by request and session identity. Hiding the popup stops polling but deliberately retains the suspension, subject to the backend allowance.

The deadline controls are hidden for Shell execution, unlimited Agent sections and inactive or input-closed sessions.

The user manually verified scoped tool termination: the Python process was terminated, its remaining script did not execute, both subsequent Agent echo tools completed, and the batch returned exit code 1 with one interrupted tool.

## Manual deadline acceptance

On December 1, 2026, the user verified the deadline controls in the restarted application.

- Resuming a paused 15-second deadline eventually interrupted the active Python tool, skipped the remaining tool in that section and continued the independent section. Exit code 1; duration 29.61 seconds.
- A paused interaction lasted 49.41 seconds, accepted repeated input, received EOF and completed naturally. Both subsequent echo tools executed; exit code 0.
- Stop run while paused interrupted the active tool and skipped both subsequent tools. Signal stopped; duration 8.60 seconds.
- Terminate tool while paused interrupted only the active process tool and continued both subsequent echo tools. Exit code 1; duration 6.47 seconds.

The complete deadline UI implementation passed all 40 batch operations, 73 focused tests, 44 Electron popup checks and 32 workspace checks.

## History

Retain relevant completed interaction sessions independently of Raw and Processed output budgets.

Use existing execution, section and tool identities.

Bound retained transcript size and session count.

Retain only recorded input and actual process output. Do not reconstruct or retain unrecorded user input.

Historical transcripts must be read-only and must never acquire live process capabilities.

History loading and transcript inspection must not change the selected root or interrupt an active execution.

## Transcript archive implementation

Each interaction run retains at most 16 relevant completed process sessions. Each transcript retains the existing maximum of 65,536 UTF-16 code units.

Relevant sessions have a detected input prompt, have been manually viewed, or have received an explicit interaction operation. Ordinary Auto-mode processes and passive deadline reads do not consume archive slots.

Archive eviction retains the newest relevant sessions and increments an omitted-session count. Per-transcript truncation metadata is preserved independently.

The archive contains immutable, serializable transcript data and original process identity, never live process capabilities, timers or pending input operations. Execution outcome remains authoritative in the existing run and tool results rather than being inferred from transcript closure.

Run completion returns the archive and remains idempotent. Explicitly unrecorded input is never added to it unless the program independently emits that input.

Manual terminal access marks the session relevant through an owner-scoped view operation. Opening the popup does not wait for acknowledgement.

The archive implementation passed all 15 new archive tests, 40 existing interaction and integration tests, 22 deadline and termination tests, and all 44 Electron popup checks.

The main process delivers the completed archive with the original execution result. History associates Agent transcripts with the original section and tool identities, and Shell transcripts with their original run.

History retains explicitly selected transcript data only. Invalid or unmatched archives are omitted and counted. Archived data is subject to existing History entry eviction.

A separate nonmodal, read-only viewer displays the transcript, original working directory, execution status and truncation metadata. Its Copy transcript action copies the retained text exactly. It does not load an old execution, change the selected root, or replace the live interactive terminal.

Viewing a transcript cannot acquire input, termination, EOF or deadline capabilities. Evicting its History entry closes the corresponding viewer.

Unfinished process output is separated from the following structural process exit marker. The separator is part of the execution log, not part of the archived child process transcript.

## Final verification and acceptance

Completed on December 2, 2026.

Automated verification:

- 14 scoped termination tests passed, including actual PowerShell termination, all section error policies and timeout precedence.
- 13 deterministic deadline clock tests and 8 interactive deadline tests passed.
- 15 bounded transcript archive tests passed.
- 11 historical transcript and exit formatting tests passed.
- All 127 combined History, archive, navigation and interaction-output regression tests passed.
- All 46 Electron popup checks passed.
- All 32 full workspace browser checks passed.
- All 31 focused execution lifecycle and real process interaction tests passed.
- The complete regression suite passed all 1,282 tests.
- Git diff validation passed.

Development test corrections:

- Corrected a mock PowerShell argument mismatch.
- Corrected a locale-dependent thousands-separator assertion.
- Extended the isolated Electron popup fixture with the actual History model and its production dependency chain.
- An existing replacement test encountered EPERM during an atomic temporary-file rename in the first complete regression run. All 13 replacement tests passed independently, followed by a successful complete regression run. The intermittent filesystem failure was not reproduced or attributed to a confirmed cause. No replacement implementation changes were made.

Manual acceptance:

- Individual termination interrupted the original Python process and continued remaining Agent tools according to the section error policy.
- Deadline suspension preserved execution time during interactions exceeding the original 15-second timeout.
- Resumption allowed the deadline to expire normally.
- EOF released the suspension and allowed natural completion.
- Whole-run Stop and scoped termination remained available during suspension.
- Two successive interactive tools retained independent transcripts.
- The first interaction remained accessible in History despite maxOutputChars=0.
- The recorded answers were correctly retained in their respective transcripts.
- Copy transcript worked.
- Historical transcript viewing did not interfere with an active interactive process.

The user explicitly confirmed all five manual History acceptance checks.

Implementation limits:

- Deadline suspension is explicit and bounded to a cumulative 15 minutes per finite section.
- Archives retain the latest 16 relevant interaction sessions per execution, with up to 65,536 UTF-16 code units per transcript.
- Archives remain in memory and follow existing five-run History retention.
- Disabling local echo prevents recording submitted input, but cannot prevent programs from independently emitting that input.
- Termination uses the existing process-tree cancellation mechanism, not a graceful terminal Ctrl+C operation.
- The redirected-stream transport is not a full terminal emulator. TTY-dependent behavior remains a separate conditional investigation in task 17F.
- Separate manual multi-instance and shutdown acceptance scenarios remain part of the final integration review; existing automated regression coverage passed.

No new production dependencies or Agent directive arguments were introduced.

## Verification

- All section policies after scoped termination.
- Whole-run Stop before and during scoped termination.
- Section timeout during termination.
- No continuation before cleanup settles.
- Stale and unauthorized termination requests.
- Actual Windows process-tree cancellation.
- Deadline suspension, resumption, expiration and cleanup.
- Multiple interactive tools in one batch.
- History retention with zero processed-output budget.
- Sensitive input recording disabled.
- Application shutdown while awaiting input.
- Multi-instance process and session isolation.
- Complete regression suite and manual acceptance.

## Suggested commit

Complete interactive execution lifecycle and History integration