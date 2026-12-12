# Recover before retrying a partially successful Agent batch

A completed dedicated file-edit invocation preceded a failed invocation in this execution.

Earlier operations may already have modified files. Agent batches are not transactions, and a later failure does not automatically roll back successful operations.

Do not blindly resend the original batch.

## Recovery procedure

1. Inspect the complete execution result, including structured failures, native exit codes, skipped operations and interruptions.
2. Establish which invocations actually ran and settled successfully.
3. Verify the current project root. A previous root switch may already have taken effect.
4. Inspect relevant Git status, staged changes and file contents. Do not assume the previous working tree state still applies.
5. Read fresh hashes and exact edit anchors for affected files.
6. Identify the first unresolved failure and any operations that still need to run.
7. Prepare a new guarded batch that preserves completed work and repairs only the remaining problem.
8. Rerun the affected tests or verification steps and inspect their actual results.

## Important boundaries

A successful edit invocation does not prove that file contents changed. A replacement can be a no-op, and later operations may have changed the same files again.

This observation does not identify all retained side effects. Native scripts, executable extensions and external processes may also modify state.

Do not automatically reset, restore, delete, overwrite or roll back user files. Do not discard unrelated changes to obtain a clean working tree.

A failed test must be investigated rather than weakened merely to pass.

If output was truncated or compressed, retrieve the missing exact evidence before preparing dependent edits.

This reminder is advisory. It does not change the execution outcome, establish permissions or authorize additional operations.