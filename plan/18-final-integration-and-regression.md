# 18 - Final integration and regression testing

Status: Pending

Source: raw.txt sections 11, 12 and 13.

Dependencies: All completed tasks through 17F.

This is the integration checkpoint for the original implementation. Tasks 19 through 21 add subsequent user-requested features and require another complete regression and manual integration review after their implementation.

## Objective

Verify that all completed features work together and that existing functionality remains reliable.

## Parser and renderer

- New invocation syntax works for every tool.
- Legacy invocation syntax does not execute.
- Unknown invocations produce explicit errors.
- Structural normalization preserves literal content.
- Nested code fences work.
- Complete raw input is preserved.
- Editing one rendered module changes only its intended source.
- Prefix and suffix input are combined correctly.
- Loading history restores the original input.
- Grid rendering preserves module order and source content.
- Grid selection and bottom-mounted module editing work correctly.
- Raw, Tools and Grid views share edits and execution behavior.
- Grid layout remains usable when resizing the input panel.

## Directory traversal

- Git-compatible nested ignore rules work.
- Global rules survive restarts.
- all=true disables filtering but retains limits.
- Tree and search stop traversal when limits are reached.
- Symbolic links are not followed.

## Sections and output

- Section settings reset correctly.
- All error policies work.
- Cumulative timeouts cancel operations.
- Raw output remains human-readable.
- Internal JSON diagnostics remain hidden.
- Processed output transformations apply consistently.
- Compression is reversible before intentional truncation.
- Compression groups are atomic.
- Line limits and section budgets are accurate.
- Output limits do not cancel modifications.

## File operations

- Hash mismatches prevent modification.
- Replace defaults to one occurrence.
- count=0 replaces all occurrences.
- Expected counts and expected ranges are validated.
- Failed patches leave files unchanged.
- Atomic writes preserve supported file characteristics.

## Application

- Workspace resizing and collapsed panels still work.
- Global ignore editor behaves correctly.
- Per-tool history statuses remain accurate.
- Test-result detection works in Shell and Agent modes.
- Test summaries remain accurate after output compression and truncation.
- Test summaries use the full history panel width without indentation.
- Selected project roots survive application restarts.
- Missing saved roots fall back safely.
- Commit reminders work across repositories.
- Multiple instances remain isolated.
- Stop cancels only the intended execution.

## Interactive execution

- Auto and Non-interactive input policies remain reliable.
- Prompt recognition and manual interaction access work.
- Explicit EOF and original-process continuation work.
- Individual tool termination follows section error policies.
- Whole-run Stop overrides scoped termination and suspension.
- Deadline suspension is explicit and bounded.
- Interaction transcripts remain available independently of output budgets.
- Historical transcript viewing cannot acquire live process capabilities.
- Multiple application instances retain independent interaction ownership.
- Application shutdown while a process awaits input performs the expected cancellation and cleanup.
- Explicitly review the remaining redirected-stream and process-tree cancellation limitations.
- Confirm that no ConPTY dependency was introduced.

## Documentation

- Every actual tool has help.md.
- Examples use the correct invocation syntax.
- Documentation matches actual runtime behavior.
- Agent instructions reflect the final protocol.
- Agent instructions fit within the 8000-character limit.
- Deferred design decisions are documented.

## Verification procedure

- Run all automated regression tests.
- Run an end-to-end Agent smoke test.
- Run a Shell smoke test.
- Exercise actual PowerShell 7 processes.
- Test temporary files and temporary Git repositories.
- Verify cancellation and failure cases.
- Check for regressions in existing UI behavior.
- Inspect Git status and the complete relevant diff.
- Update the roadmap only for verified completed tasks.

## Commit

Commit final integration fixes and regression tests after successful verification.

Suggested commit: Complete agent tooling integration and regression coverage

Do not automatically push.