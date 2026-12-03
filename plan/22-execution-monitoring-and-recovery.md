# Task 22 - Execution monitoring and recovery

## Motivation

A reported Agent run became stuck on a ripgrep command without an explicit filesystem path.

The original command ran through exec with the Auto input policy. Ripgrep detected readable stdin and selected stdin search instead of filesystem traversal.

Controlled reproduction confirmed the behavior through ripgrep debug output. An eight-second section timeout successfully cancelled the search. Execution subsequently recovered, with no additional orphaned ripgrep processes observed.

Preserve the existing interactive PowerShell transport. Silent execution does not necessarily mean a process is waiting for input.

## 22A - Explicit native ripgrep searches

- [x] Reproduce the reported stdin ambiguity.
- [x] Implement structured ripgrep arguments.
- [x] Require an explicit filesystem path and pattern.
- [x] Launch ripgrep directly with unavailable stdin.
- [x] Validate root containment and selected target type.
- [x] Integrate process cancellation and settlement.
- [x] Distinguish no matches from execution failures.
- [x] Register Agent parser, execution, Help and read-only tracking.
- [x] Support Raw, Tools and Grid.
- [x] Reject statically identifiable direct ripgrep calls inside exec.
- [x] Preserve intentional ripgrep usage inside pwsh and Shell.
- [x] Complete automated and manual integration acceptance.
- [x] Give Paste and Copy matching blue styling, without changing Copy file.

### Supported usage

    ~~:rg path="." pattern="class Mesh|struct Mesh" context=6
    ~~:rg path="src" pattern="SetVerticesPC" globs='["*.h","*.cpp"]'

The native tool requires an installed ripgrep executable discoverable through an absolute PATH directory.

Use built-in Help for the full argument contract.

The exec restriction uses PowerShell's AST before executing the command line. It rejects statically identifiable rg and rg.exe invocations, including calls inside nested script blocks. Strings, comments and ordinary arguments mentioning ripgrep remain valid.

The restriction is not a security sandbox. Dynamic command names and aliases are not resolved. Advanced or intentional stdin searches remain available through pwsh.

The native tool uses ripgrep's own ignore rules and traversal behavior. It does not duplicate the built-in search tool's custom global ignore configuration or scan limits.

No automatic termination and replay of silent commands is introduced.

### Verification - 2026-12-03

- Dedicated ripgrep argument tests: 16 passing.
- Dedicated native runner tests: 16 passing.
- Agent ripgrep integration tests: 10 passing.
- Exec ripgrep restriction tests: 9 passing.
- Execution regression: 64 passing.
- Workspace browser scenarios: 93 passing.
- Interaction browser scenarios: 46 passing.
- Complete repository regression: 1,802 passing, zero failures or skips.
- Git diff validation passed.
- Manual acceptance after restart passed.

Manual acceptance completed in 0.76 seconds. Both structured searches succeeded, the direct exec invocation was deliberately rejected, and the final recovery operation completed. The expected overall exit code was 1.

The blue Paste and Copy styling and unchanged Copy file styling were covered by browser regression and manual acceptance.

## 22B - Live execution monitoring

- [x] Define execution progress and activity contracts.
- [x] Publish active run, section and tool identity.
- [x] Expose requested, completed, failed, interrupted and skipped operations accurately.
- [x] Display elapsed run and current tool time.
- [x] Display time since actual tool output.
- [x] Display finite section deadline state, including explicit pauses.
- [x] Distinguish available, unavailable and closed process input.
- [x] Provide an informational warning after prolonged silence.
- [x] Add a compact, collapsible execution status bar.
- [x] Keep monitoring independent of the Interaction popup.
- [x] Verify streaming, cancellation, stale events and rapid tool transitions.

The monitor supports Shell and Agent execution. Hotfix remains outside this monitoring interface.

The renderer polls compact read-only execution snapshots every 250 milliseconds, with at most one outstanding snapshot request. Polling stops on execution completion. A generation guard rejects responses from previous executions.

The backend uses unique run identities, scheduler operation identities and monotonic timing. Input state comes from the matching interaction lifecycle rather than inferred process behavior.

The collapsed monitor shows the current operation, elapsed time or prolonged silence, and Agent progress based on settled operations. Expanded details include timing, section deadline, input availability and outcome counts.

The silence threshold is 30 seconds. A snapshot request outstanding for two seconds produces a separate telemetry-delayed state, not an assertion that the tool is silent or waiting for input.

Monitoring remains independent of section output budgets and the interaction transcript. Input availability does not establish whether the process is reading stdin.

Synchronous backend work may temporarily delay telemetry retrieval. A permanently unresolved request prevents further polling until it settles, avoiding an accumulation of outstanding requests.

### Verification

- Agent execution snapshot tests: 11 passing.
- Shell and input snapshot tests: 8 passing.
- Snapshot IPC tests: 18 passing.
- Monitor polling and presentation tests: 19 passing.
- Workspace browser acceptance covers monitor layout, progress, deadline and silence states, narrow windows, polling cleanup, and stale responses.

Silence is informational, not evidence that a command is blocked. Do not automatically send input, close stdin, cancel execution or replay commands.

Use monotonic timing for elapsed durations and countdown calculations.

Monitoring must not change existing Raw output, Processed output, History, section error policies or execution accounting.

## 22C - Explicit skip controls

- [x] Add Skip tool and Skip section scheduler operations.
- [x] Reuse existing cancellation and settlement infrastructure.
- [x] Validate active execution and operation identity.
- [x] Integrate guarded main-process IPC and renderer controls.
- [x] Preserve Stop precedence and root authorization safeguards.
- [x] Update interruption and skip accounting.
- [x] Verify deadline and cancellation races.
- [x] Test real process cancellation and continued execution.

Skip tool cancels the active tool and continues with the next tool after settlement.

Skip section cancels the active tool and skips the remaining operations in the current section, then continues with the next section after settlement.

Both are explicit user overrides of ordinary section error handling. Existing Terminate tool remains subject to the section error policy.

Manually interrupted operations must not be reported as successful. A run containing manual skips must not report an entirely successful exit.

Skipping does not reverse modifications already performed.

Root guards must not become bypassable through skipping. Stop takes precedence over pending skip requests.

Hotfix retains atomic publication semantics and does not permit partial publication through skipping. Shell has no Agent tool or section sequence to skip.

Both controls remain accessible beside the collapsed or expanded monitor. The renderer uses backend availability flags and requires a complete operation identity. Requests disable both controls until rejection or a confirmed operation transition.

The main process checks sender ownership, execution mode, finalization and shutdown state. The scheduler independently validates the run, section and tool identity.

Active root guards cannot be skipped. Skip section is unavailable when the current section contains an unexecuted root guard. Existing ordinary error-policy behavior is unchanged.

Precedence is Stop run, section timeout, manual skip, then ordinary tool outcome. An accepted skip does not imply completed cancellation. Subsequent execution waits for settlement.

The active cancelled tool counts as interrupted. Pending operations bypassed by Skip section count as skipped. Skip tool marks the affected section failed; Skip section marks it interrupted. Either produces a nonzero run result unless Stop or timeout determines the final signal.

### Verification

- Dedicated scheduler and real PowerShell cancellation tests: 19 passing.
- Related lifecycle regression: 131 passing.
- Skip IPC and renderer controller tests: 18 passing.
- Combined integration regression: 124 passing.
- Dedicated browser acceptance: 20 test entries passing, including 94 workspace and 46 interaction scenarios.

Manual acceptance on 2026-12-03 completed in 10.52 seconds:

- Skip tool interrupted the first sleeping process and continued within the same section despite error=stop.
- Skip section interrupted the second sleeping process and skipped the remaining operation in that section.
- The next section executed successfully.
- Six requested, five started, five returned, three successful, two interrupted, one skipped.
- Zero execution failures and zero timed-out sections.
- Expected overall exit code: 1.

## 22D - Final integration

- [x] Complete dedicated scheduler and telemetry tests.
- [x] Complete workspace and interaction browser regression.
- [x] Run the complete repository test suite.
- [x] Complete remaining manual execution-monitor visual acceptance.
- [x] Complete manual Skip tool and Skip section acceptance.
- [x] Update CLI and relevant built-in Help.
- [x] Finalize SystemPrompt within the normalized character limit.
- [x] Review final changes and commit scope.
- [x] Obtain explicit authorization for the reviewed Task 22 commit.

### Final regression - 2026-12-03

The complete repository suite passed all 1,895 tests in 80.04 seconds. There were no failures, cancellations or skipped tests.

Browser scenario counts: 94 workspace, 46 interaction and 10 editor. Git diff validation passed.

The workspace browser fixture emits a missing git-tracking:get handler diagnostic. This is a known fixture limitation; the suite passes. It is not evidence of a production Git tracking failure.

Manual ripgrep, skip and execution-monitor acceptance passed.

The final manual monitor acceptance ran a PowerShell command with 35 seconds of silence followed by resumed output and a further five-second delay. All three requested operations completed successfully in 40.71 seconds, with exit code 0, no failures, interruptions, skipped operations or timed-out sections. The user confirmed the monitor presentation.

The application was restarted following final verification. Documentation verification passed all 11 Help tests. The final normalized SystemPrompt occupies 7,898 of 8,000 characters, leaving 102 characters of spare capacity.

The reviewed implementation commit scope contains 43 files. Explicit user authorization was obtained before staging and committing.

The final regression includes the defensive requirement for a complete operation identity before enabling the skip controls.

Unrelated bug report files and generated prompt archives remain excluded from implementation commits.