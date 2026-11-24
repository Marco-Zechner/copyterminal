# 15 - Git commit reminders

Status: Pending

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