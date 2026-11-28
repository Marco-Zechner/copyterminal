# 15 - Git commit reminders

Status: Complete

Implemented repository-specific persistent run counters, commit age, branch reporting, HEAD-based counter resets, conservative read-only classification and concurrent counter protection.

Accepted executions count as cycles, regardless of whether the user pasted input before running. Rejected executions and status-only refreshes do not increment the counters.

Repository observations are serialized with persistent counter updates, preventing stale concurrent observations from overwriting newer tracking state. Configuration locks support safe recovery of owner markers belonging to confirmed dead processes.

A compact toolbar indicator displays the selected repository's branch, commit age and execution count. Tracking information refreshes on startup, root changes and execution completion. Both Agent and Shell run suffixes include tracking information.

Verification:
- Eighteen Git tracking regression tests passed.
- Sixteen configuration lock and recovery tests passed.
- Nine Git status controller tests passed.
- Twenty repeated concurrent acquisition and recovery stress tests passed.
- Full regression suite passed.
- Application restart persistence, Shell suffix integration, independent temporary repository counters and external commit detection were manually verified.

Intentional limitations:
- Commit information refreshes on relevant application events rather than through continuous background polling.
- Unknown or legacy lock formats require manual inspection.
- PID reuse and unavailable process-liveness information cause conservative lock retention rather than unsafe removal.
- External Git operations do not participate in CopyTerminal's configuration locks; subsequent observations refresh the current HEAD.

Source: raw.txt appendix about commit frequency.

Dependencies: None.

## Objective

Encourage regular commits without automatically modifying Git history.

## Implementation

- Detect whether the selected root belongs to a Git repository.
- Resolve the canonical repository root.
- Read the current HEAD commit identifier and commit timestamp.
- Track completed paste-and-run cycles since the last observed commit.
- Avoid incrementing the counter multiple times for one cycle.
- Define and document behavior for runs without a preceding paste.
- Reset the counter when HEAD changes.
- Refresh commit information after runs and root changes.
- Display elapsed time since the last commit.
- Display the number of cycles since the last commit.
- Track repositories independently.
- Persist the relevant counters across restarts.
- Handle repositories without an initial commit.
- Handle missing Git and non-Git directories gracefully.

## UI

Choose a compact location in the existing status or toolbar area.

Avoid intrusive modal reminders.

Do not automatically stage, commit or push files.

## Acceptance criteria

- Repeated paste-and-run cycles update the counter.
- A new commit resets the count.
- Switching repositories restores their independent counters.
- External commits are detected.
- Non-Git roots do not display misleading commit statistics.

## Verification and commit

Test with temporary Git repositories, external commits and application restarts.

Run regression tests, review the diff and commit.

Suggested commit: Add repository-specific commit age and execution cycle reminders