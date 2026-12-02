# 18 - Final integration and regression testing

Status: Complete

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

## Integration fixes

### Bounded Windows atomic replacement retries

The initial integration regression run passed 1,281 of 1,282 tests. A filesystem safety test failed with EPERM while renaming a temporary file over its existing destination.

An earlier complete regression run during Task 17E encountered the same kind of failure in the replacement tool tests.

Both failures were intermittent. The underlying operating-system cause was not established.

The shared atomic file publication implementation now retries Windows EPERM, EBUSY and EACCES rename failures using bounded delays of 10, 25, 50 and 100 milliseconds.

Every attempt repeats the original destination path and hash checks. Cancellation checkpoints surround waiting and publication. New-file hard-link publication remains unchanged.

The destination is never deleted to force replacement. Persistent failures retain the existing failure and cleanup behavior.

The implementation preserves synchronous file tool interfaces. Incoming UI events may be delayed during synchronous retry waiting; monotonic deadline checkpoints remain effective.

Verification completed December 2, 2026:

- All 37 independent baseline filesystem tests passed before modification.
- All 8 new deterministic retry tests passed.
- All 50 existing filesystem safety, replacement, cancellation and patch tests passed.
- Both changed JavaScript files passed syntax validation.
- The complete regression suite passed all 1,290 tests using the compact dot reporter.
- All 16 implementation batch operations succeeded.
- Git diff validation passed.

No new production dependencies were introduced.

These results establish the intended retry behavior and existing regression guarantees, not the elimination of every possible Windows filesystem error.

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

## Final acceptance results

Completed December 2, 2026.

### Automated verification

- Complete regression suite: 1,290 tests passed using the compact dot reporter.
- All 8 deterministic Windows rename retry tests passed.
- All 50 existing filesystem safety, replacement, cancellation and patch tests passed.
- All 46 interactive popup browser checks passed.
- All 32 workspace browser checks passed.
- All 10 shared editor browser checks passed.
- JavaScript syntax validation and Git diff validation passed.

### Actual application smoke test

The application was restarted at 02:20:32 to load the updated atomic file publication implementation.

All 36 operations in the subsequent documentation and Agent smoke-test batch succeeded.

Verified:

- Tool registry and Help availability.
- File creation, tree inspection, reading and searching.
- Replacement dry runs leave the original file unchanged.
- Guarded line replacement and unified diff application preserve unrelated content.
- A zero-character processed-output budget does not prevent file creation.
- Temporary smoke-test files and their empty directory are removed.
- Interactive input reaches the original PowerShell process.
- The original script and subsequent Agent tools continue successfully.

The smoke-test batch returned exit code zero.

### Multiple application instances

Two separate CopyTerminal instances ran the same interactive Shell script concurrently.

Instance A:

- Application started at 02:20:32.
- PowerShell PID 31028.
- Received identifier A.
- Cancelled while awaiting the second input.
- Returned exit code 1.

Instance B:

- Application started at 02:22:26.
- PowerShell PID 32820.
- Received identifier B.
- Continued independently after instance A was cancelled.
- Received completion value 123.
- Returned exit code zero.

The user confirmed independent interaction, cancellation, History entries and transcripts.

### Shutdown during interaction

Instance B started another interactive execution with PowerShell PID 32676.

The user closed instance B while its process was awaiting input.

A subsequent process lookup from instance A returned no matching process. Instance A remained open and completed another Shell execution successfully.

All 12 manual instance isolation and shutdown acceptance checks were confirmed.

### Documentation

- The affected file-tool Help documents describe bounded Windows rename retries.
- Task 05 records the updated atomic replacement policy and its limitations.
- The SystemPrompt contains 7,980 characters after newline normalization, within its 8,000-character limit.
- No new production dependencies were introduced.
- ConPTY remains deferred as documented in Task 17F.

### Remaining limitations

Bounded rename retries improve resilience to transient Windows filesystem errors. The underlying cause of the earlier EPERM failures remains unconfirmed.

Synchronous filesystem work can temporarily delay incoming UI cancellation events. Deadline checkpoints remain effective.

Hash validation and path inspection do not eliminate every possible concurrent filesystem race.

Interactive execution remains redirected-stream based rather than a complete terminal emulator. Process-tree cancellation retains its documented limitations.

Task 18 completes integration of the original implementation. Tasks 19 through 21 remain pending and require subsequent complete regression and manual integration verification.

## Commit

Commit final integration fixes and regression tests after successful verification.

Suggested commit: Complete agent tooling integration and regression coverage

Do not automatically push.