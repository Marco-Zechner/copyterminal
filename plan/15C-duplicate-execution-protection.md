# 15C - Duplicate execution protection

Status: Complete

Implemented:
- Exact effective-source matching against all five retained history entries.
- Shared duplicate detection for Shell and Agent Raw, Tools and Grid.
- Matching independent of root folder, execution outcome and input presentation.
- Native modal confirmation with Cancel as the default action.
- Matching execution timestamps, statuses and root folders.
- Temporary amber history highlighting, automatic History panel expansion and scrolling to the newest match.
- Per-attempt confirmation without permanent exemptions.
- Execution preparation guards against repeated Run clicks and overlapping confirmations.
- Source, mode and root revalidation after asynchronous preparation and confirmation.
- Preservation of editor contents, unsaved rendered edits, previous output and history on cancellation.
- Focus restoration after resolving confirmation.

Verification:
- Seven new history matching and highlighting regression tests passed.
- All 67 targeted regression tests passed.
- All 21 Electron workspace checks passed.
- Exact IPC assertions verified that cancelled, dismissed and stale confirmations did not start executions.
- Complete regression suite passed with 634 tests.
- Manual runtime verification confirmed initial execution, cancellation, intentional reruns, edited Agent input and Shell duplicate protection.
- Git diff validation passed.

Limitations:
- Protection is limited to the five retained in-memory history entries in the current application instance.
- History is not shared between instances or persisted across restarts.
- Exact matching intentionally does not detect semantically equivalent commands or equivalent filesystem effects.
- History remains expanded after duplicate confirmation.
- Existing Electron CSP and mock IPC warnings remain outside this task's scope.

Source: User-requested safeguard against accidental repeated execution.

Dependencies: 09, 12.5, 15A, 15B.

## Objective

Prevent accidental repeated execution when the exact Shell or Agent input already exists in retained run history.

Warn before execution while allowing intentional reruns.

## Duplicate detection

- Check all retained history entries, not only the most recent run.
- Compare the complete effective input source, including prefix, raw input and suffix.
- Require the same execution mode: Shell or Agent.
- Compare exact source characters, including whitespace and line endings.
- Do not compare normalized text, rendered HTML, tool summaries or output.
- Agent Raw, Tools and Grid views must use the same effective source.
- Synchronize rendered edits before checking for duplicates.
- Detect duplicates regardless of previous success, failure, interruption or timeout.
- Detect duplicates even when the selected root folder differs.
- Show previous and current root folders when available and relevant.
- Do not require persistent history beyond the currently retained entries.

## Confirmation dialog

- Show a modal confirmation before starting any matching execution.
- Clearly explain that the exact input has already been executed.
- Display matching run timestamps, execution status and mode.
- Offer Cancel and Run again actions.
- Cancel must be the default and safe action.
- Escape and dialog dismissal must cancel.
- Require an explicit confirmation to proceed.
- Avoid opening multiple confirmation dialogs for repeated Run clicks.
- Block concurrent execution preparation while the dialog is active.
- Revalidate the prepared input, execution mode and root if they can change while awaiting confirmation.
- A confirmation authorizes only that specific execution attempt.

## History highlighting

- Visually highlight every retained matching history entry.
- Expand the history panel if necessary to make matches visible.
- Scroll the most recent matching entry into view where practical.
- Use an amber warning style distinguishable from ordinary selection and execution status.
- Highlight matches without loading their input or output into the current workspace.
- Preserve current editor contents and unsaved edits.
- Clear transient highlighting when the confirmation is resolved.
- Restore focus appropriately after dismissal.

## Execution semantics

- Perform duplicate detection before launching processes or executing tools.
- Cancellation must not create a history entry, clear output or modify project files.
- Confirmation permits one normal execution.
- Confirmed duplicate runs receive ordinary history entries.
- Later repeated executions require confirmation again.
- Do not introduce a permanent allowlist or disable the safeguard globally.
- Preserve existing parsing, preparation, cancellation and execution behavior.

## Architecture

- Reuse the exact-source editor API and AgentSource serialization.
- Centralize duplicate detection in shared execution preparation.
- Use retained RunHistory data as the authoritative history source.
- Keep matching logic independent of dialog rendering.
- Reuse the same protection for every input rendering mode.

## Acceptance criteria

- Exact duplicate Shell input triggers confirmation.
- Exact duplicate Agent input triggers confirmation in Raw, Tools and Grid.
- Duplicate detection examines every retained history entry.
- Changed source does not trigger an exact-match warning.
- Different execution modes are not considered duplicates.
- Changed root folders do not bypass the warning.
- Failed and interrupted runs are included.
- Multiple matches are highlighted.
- Cancelling preserves editor contents, output and history.
- Confirming starts exactly one execution.
- Repeated Run clicks cannot start concurrent preparations or confirmations.
- History eviction removes entries from duplicate detection.
- Existing execution and history regression tests pass.

## Verification and commit

Add unit tests for exact matching and history eviction.

Add integration tests for cancellation, confirmation, repeated Run clicks and source synchronization across input modes.

Manually verify popup focus, keyboard dismissal, history highlighting and intentional reruns.

Run the complete regression suite, review the diff and commit.

Suggested commit: Warn before rerunning identical retained execution input