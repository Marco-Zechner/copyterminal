# 17B - Bidirectional process communication

Status: Complete

Dependencies: 17, 17A.

## Objective

Establish reliable bidirectional communication with the existing Shell or Agent process before implementing the interactive popup.

Interaction must preserve the original process and execution identity.

## Verified findings

Tested with PowerShell 7.6.10 on Windows.

- Native programs can receive input through the existing redirected stdin.
- Native programs that terminate normally allow subsequent PowerShell commands to execute without requiring stdin EOF.
- The existing merged output pipeline buffers native output without trailing newlines.
- Direct script invocation delivered both partial calculator prompts before input and completed naturally.
- Start-Process with NoNewWindow also delivered partial prompts and completed naturally.
- Explicit System.Diagnostics.Process launching without redirected streams failed the interaction experiment and timed out.
- Console.ReadLine can receive input even with NonInteractive enabled.
- Read-Host rejects NonInteractive execution.
- Removing NonInteractive allowed Read-Host to receive input, but its prompt text was not observable in captured output.

## Architectural direction

Prefer ordinary redirected process streams for basic line-oriented interaction.

Investigate direct PowerShell script invocation for interaction-capable executions.

Retain the existing process lifecycle, executable discovery, cancellation, output ownership and test result capture.

Do not require users to rewrite ordinary native program invocations using Start-Process.

The initial prototype may select interaction capability explicitly before launching the process. This does not settle the final default behavior or require a separate user-facing execution mode.

## Diagnostic investigation outcome

The corrected experiments established:

- Direct script invocation supports partial stdout prompts and multiple input exchanges.
- Explicit stdin closure allows EOF-dependent native programs to finish and the enclosing script to continue.
- Partial stderr prompts reach the underlying pipe immediately but are buffered by CopyTerminal's line-oriented diagnostic decoder.
- Direct invocation preserves native exit codes and terminating PowerShell error detection.
- Direct invocation misses nonterminating PowerShell errors when later commands succeed.
- ErrorVariable collection detects nonterminating errors but incorrectly classifies handled exceptions and SilentlyContinue errors as failures.
- Neither experimental bootstrap is suitable as an unconditional replacement for the existing bootstrap.

The original bootstrap remains in production while shared input infrastructure is implemented.

The initial input capability is internal and opt-in. It is not yet a user-facing execution option.

Do not silently weaken diagnostic guarantees to support interaction.

## Process input implementation

Shell and Agent process tools support an internal opt-in process input capability.

The capability provides exact UTF-8 writes and explicit EOF. Writes are limited to 64 KiB, and only one input operation may be pending.

Capabilities are bound to their original child process and invalidated on process exit, stream closure, errors or cancellation.

Agent capabilities additionally validate active run identity, section identity, tool identity, cancellation state and cumulative section deadlines.

Ordinary executions retain immediate stdin closure.

The first 28 input unit and integration tests passed. The Agent routing regression run passed all 65 tests.

## Incremental stderr decoding

Ordinary stderr is streamed without waiting for line endings.

Only possible diagnostic prefixes and tagged diagnostic records are buffered. Exact line endings, split UTF-8 characters, malformed diagnostic content and original test output capture are preserved.

The existing diagnostic protocol recognizes tags at the start of physical stderr lines. This change does not introduce a separate diagnostic channel or guarantee detection of tags embedded in ordinary output.

Native program output buffered inside PowerShell itself cannot be recovered by this decoder.

## Native interactive execution transport

The production bootstrap remains the default.

An internal nativeInteraction option selects direct script invocation without the merged object-processing pipeline. It requires a process input handler.

Both transports use the same PowerShell runtime, temporary script lifecycle, process cancellation, UTF-8 stream decoding and test result capture.

Native interactive execution starts with ErrorActionPreference set to Stop and PSNativeCommandUseErrorActionPreference set to false.

This intentionally changes the default treatment of unhandled PowerShell errors: they terminate interactive scripts immediately rather than allowing later statements to run before classifying execution as failed.

Handled exceptions and explicitly suppressed errors remain governed by PowerShell. A script that overrides ErrorActionPreference or explicitly requests Continue may produce nonterminating errors without a failing exit code. This limitation must be documented before user-facing activation.

Native stderr alone is not considered failure. Native and explicit script exit codes remain authoritative.

Terminating exceptions continue to produce tagged diagnostics. A separating newline is emitted before the diagnostic tag in this transport to prevent an unterminated stderr prompt from obscuring the record.

The option remains internal during Task 17B. Agent applies it only to pwsh and exec; Git and other tools retain their existing behavior.

PowerShell remains NonInteractive at process launch. Console.ReadLine is supported, but Read-Host is not supported by this transport.

Native programs that explicitly pipe or redirect their own output, require a real terminal, or buffer output internally may still require different handling.

The transport must be chosen before process launch. It cannot be substituted into an already running execution.

## Completed investigation

All process communication requirements were exercised through automated tests using the actual PowerShell 7.6.10 runtime.

Direct invocation was selected for the opt-in native interaction transport. ErrorVariable collection was rejected because it incorrectly classifies handled and suppressed errors as failures.

The existing standard execution transport retains its original diagnostic semantics.

## Deferred decisions

- Task 17C: Input IPC, ownership validation, popup rendering, interaction controls and connection to the original execution.
- Task 17D: Explicit activation, manual interaction access, prompt detection and the default stdin policy.
- Task 17E: History integration, timeout suspension, individual tool termination and application lifecycle acceptance.
- Task 17F: Evaluate ConPTY if redirected streams cannot satisfy practical interaction requirements.

Universal detection of programs waiting for input is not guaranteed. The native interaction transport must be selected before launch and cannot be substituted into an already running process.

Native interaction is still internal and opt-in. The application does not yet expose an interactive popup or change ordinary user execution defaults.

## Acceptance criteria

- Two or more independent input exchanges with the same process.
- Partial prompts visible before input is submitted.
- Successful native exit without forced EOF.
- Subsequent PowerShell commands execute normally.
- Subsequent Agent tools execute exactly once.
- Ordinary native stderr warnings do not become false execution failures.
- Genuine PowerShell errors remain observable and correctly classified.
- Input cannot accidentally target a later execution.
- User Stop and process cleanup remain reliable.
- Non-interactive execution behavior remains unchanged during prototyping.

## Scope

No interactive popup, automatic prompt recognition or timeout suspension in this task.

No new production dependencies until the existing process-stream approach has been evaluated.

## Final verification

Completed December 1, 2026.

- Both generated PowerShell bootstrap variants passed execution smoke tests.
- All focused process input, stream decoding and native interaction tests passed.
- Existing execution, diagnostic, section policy, cancellation and test result capture regressions passed.
- Actual native programs received multiple answers while retaining their original process identity.
- Partial stdout and stderr prompts were observable before input submission.
- Native processes completed naturally without requiring premature EOF.
- Explicit EOF supported programs waiting for stream closure.
- Subsequent PowerShell statements and Agent tools executed normally after successful interaction.
- Stale input capabilities could not target subsequent processes.
- Native interactive Shell and Agent cancellation passed.
- Native interactive section deadlines and recovery policies passed.
- Structured error detection after unterminated stderr passed.
- The complete regression suite passed.
- No new npm dependencies were introduced.
- No user-facing interactive behavior was enabled.

Known limitations remain documented above, including the strict default PowerShell error policy in native interaction, explicit error preference overrides, Read-Host incompatibility, and applications requiring a real terminal.

## Commit

Add bidirectional process communication infrastructure