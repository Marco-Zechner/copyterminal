# 20 - Agent input Hotfix mode

Status: Complete

Dependencies: 05, 06, 07, 08, 12, 12.5, 12.6, 12.7, 14, 15A, 15B, 15C, 15D, 15F, 15G, 18.

## Objective

Introduce a dedicated Hotfix mode for repairing the current Agent input document without rewriting the entire batch.

Hotfix commands operate exclusively on the Agent input text in memory.

They must never execute the Agent input or modify project files.

A failed Hotfix must produce copyable diagnostic output so the assistant can generate another targeted correction.

## Workspace modes

Extend the workspace mode selector:

- Shell
- Agent
- Hotfix

Hotfix has its own editable source document.

Switching modes preserves each document independently.

Hotfix mode provides a yellow Fix button instead of Run.

Fix execution appears in History with its own original input, output, progress and execution result.

The resulting Agent document remains available in Agent mode for inspection and later execution.

Do not automatically execute the corrected Agent input.

Successful Fix clears the Hotfix instructions and returns to Agent Raw. Failed, cancelled and rejected corrections retain their instructions. Successful and unsuccessful execution snapshots remain available in History.

## Protocol

A Hotfix uses its own boundary markers:

    @hotfix-start
    ~~:read path="agent-input"
    @hotfix-end

Reuse existing invocation conventions, fenced payloads and applicable tool semantics.

Use a single explicit virtual target named agent-input.

The target is not a filesystem path.

A standalone Hotfix block can be pasted directly into Hotfix mode.

The assistant can also append a Hotfix block after a complete Agent batch in the same copyable Markdown code block.

When the combined text is pasted into Agent mode:

- Identify the Agent document and appended Hotfix document.
- Preserve the Agent source exactly, excluding the extracted Hotfix portion.
- Populate the Hotfix editor with the extracted repair instructions.
- Automatically switch to Hotfix mode.
- Wait for the user to click Fix.

Extraction must be fence-aware and must not mistake literal examples or fenced payloads for boundaries.

Malformed, ambiguous, overlapping or incomplete envelopes must produce diagnostics rather than silently discarding source text.

Provide manual Hotfix access when automatic extraction cannot safely identify the intended documents.

Explicit Paste or whole-document native paste authorizes replacement of existing Hotfix instructions without a confirmation dialog. Unsafe extraction preserves both documents.

## Invalidation marker

Preserve the existing Agent invalidation semantics.

An invalidated Agent batch must remain non-executable until explicitly repaired.

Hotfix mode must be able to inspect and repair an invalidated Agent document without executing it.

Define how a Hotfix can remove an invalidation marker using guarded text edits.

The extraction and repair architecture must not weaken the unconditional invalidation check for actual Agent execution.

Do not automatically remove an invalidation marker merely because a Hotfix exists.

## Supported tools

Initially support:

- read
- search
- replace
- overwrite-lines
- patch
- echo
- help

Investigate applicable section directives and output processing.

Reuse existing text algorithms, range validation, literal matching, expected counts, dry runs, hashes and diagnostics wherever practical.

Separate text manipulation from filesystem access where required.

Do not implement an unrestricted virtual filesystem.

Reject process execution, Git, root switching, file creation, deletion and other tools with external side effects.

Reject any target other than the explicit Agent input document.

Hotfix Help must list only the supported tools and their actual arguments.

## Atomic document updates

Capture the original Agent input and its revision or hash when Fix begins.

Execute supported edit operations against an isolated in-memory working copy.

Reads and searches within the Hotfix observe the current working copy, including successful preceding edits.

If an operation fails, is cancelled or cannot complete safely, do not apply the working copy to the real Agent document.

On successful completion, validate that the original document has not changed independently.

Commit the resulting document as one editor update.

Never overwrite unrelated edits made while a Hotfix was running.

Preserve the original document on revision mismatch.

Define section error-policy behavior explicitly so continuation cannot accidentally commit a partially failed Hotfix.

Provide a clear distinction between tool-level success, Hotfix success and whether the resulting Agent source is executable.

A successful textual correction may still leave other Agent syntax errors. Report existing diagnostics without silently rewriting unrelated source.

## Editor integration

The corrected canonical Agent document must update Raw, Tools and Grid consistently.

Reuse existing source serialization and diagnostics.

Support repairing malformed Agent syntax, not only already parsed Agent modules.

Do not normalize or reserialize unrelated source unnecessarily.

Preserve undo and redo behavior, preferably treating the complete successful Hotfix as one undoable edit.

Define selection and scroll restoration after applying a correction.

## History and results

Record Hotfix executions as a distinct History mode.

Show individual tool outcomes and whether changes were applied.

Retain useful failure output even when no document changes are committed.

Allow copying Hotfix output using existing output controls.

Loading historical Hotfix input must not automatically apply it to the current Agent document.

Associate historical corrections with their original document identity or snapshot according to existing bounded History policy.

Keep History navigation and duplicate-run protection coherent with the new mode.

Hotfix activity must not be misclassified as execution of filesystem tools or repository modifications.

## Verification

- Standalone Hotfix paste and execution.
- Combined Agent and Hotfix paste.
- Automatic document extraction and mode switching.
- Multiple guarded corrections in one Hotfix.
- Exact matching, expected counts and source hashes.
- Read and search against the working copy.
- Unified diff and exact line-range corrections.
- Failed correction leaves the original Agent source unchanged.
- Cancellation leaves the original Agent source unchanged.
- Concurrent document modification is not overwritten.
- Invalidated and malformed Agent source can be repaired.
- Literal marker text inside payloads is preserved.
- Unrelated source, fences and whitespace remain intact.
- Unsupported tools and paths cannot access the filesystem or launch processes.
- Successful correction updates Raw, Tools and Grid consistently.
- Failed and successful Hotfix executions appear in History.
- Copyable failure output supports another repair attempt.
- Undo and redo remain coherent.
- Root, Git tracking and application instance isolation.
- Complete regression suite and manual acceptance.

Update protocol documentation, Help, CLI documentation and SystemPrompt.

The compact prompt will need further compression to accommodate the Hotfix protocol.

Suggested commit: Add atomic Agent input Hotfix execution mode

## Implemented design

- Restricted virtual document tools with shared text algorithms and isolated worker execution.
- Atomic revision-checked publication with mixed-line-ending preservation.
- Cumulative section deadlines, immediate invocation output and complete execution outcomes.
- Raw, Tools and Grid integration, advisory validation, clipboard extraction and target-aware duplicate protection.
- Successful Fix returns to Agent Raw; explicit Paste replaces Hotfix instructions without confirmation.
- Canonical keyboard undo and redo, bounded History and no automatic execution of repaired Agent input.

## Verified limitations

- Publication preserves prefix and suffix content and rejects unrepresentable or ambiguous fragment-boundary changes.
- Oversized corrections exceeding undo retention are rejected.
- Transient rendered instruction edits that are fully reverted are not independently revision-tracked.
- Synchronous result-output processing is checked after returning; section-closing bookkeeping is outside the final deadline check.
- Syntax validation is advisory and may be unavailable.

## Verification results

- 316 dedicated Hotfix tests passed.
- Complete repository regression: 1649 tests passed before the final workflow adjustments.
- All 69 workspace browser scenarios passed after the workflow adjustments.
- Manual acceptance and updated successful-Fix/Paste behavior verified by the user.