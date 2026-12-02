# Interactive execution and PowerShell modernization

Status: Reviewed and accepted; follow-up implementation pending.

Related task: 17 - Interactive shell feasibility investigation.

## 1. Objective

Allow users to interact with an already running Shell execution or Agent process tool when the underlying program requires input.

The interactive popup is an interface to the existing execution, not a separate terminal session.

Example workflow:

1. An Agent batch creates a Python calculator.
2. A pwsh tool starts the calculator.
3. The calculator requests user input.
4. CopyTerminal opens an interactive popup connected to the running process.
5. The user interacts with the calculator.
6. The calculator exits.
7. The original tool completes and the Agent batch continues.

The process must not be restarted, duplicated, migrated or silently rerun.

The same design applies to normal Shell executions.

## 2. Current execution architecture

CopyTerminal currently launches powershell.exe, corresponding to Windows PowerShell 5.1.

The shared execution infrastructure creates temporary UTF-8 BOM scripts and a bootstrap script, starts an independent PowerShell process with redirected standard streams, captures human-readable output and structured diagnostics, and cleans up after process settlement.

The current bootstrap uses non-interactive, no-profile execution.

Shell and Agent process tools currently close standard input after starting the process. Programs that request input may fail with EOF or otherwise be unable to receive input.

The current output renderer is a source-preserving text viewer with syntax highlighting, not a terminal emulator.

Each application instance has independent execution state. Existing process cancellation, shutdown coordination, output processing, test result detection, root authorization and History behavior must remain intact.

## 3. PowerShell modernization

Recommended target: PowerShell 7.6 LTS using pwsh.exe.

PowerShell 7 installs alongside Windows PowerShell 5.1. It provides modern .NET integration, improved native command argument handling, modern language features and more consistent UTF-8 defaults.

Modernization should be implemented as an independent follow-up task before interactive execution changes.

Use one shared executable resolution mechanism for:

- Shell mode.
- Agent pwsh.
- Agent exec.
- PowerShell-based Git execution where applicable.
- Live PowerShell syntax diagnostics.

The execution engine and diagnostics must agree about the active PowerShell version.

Resolve and validate the selected executable explicitly. Report the active engine and version. Do not silently use a different interpreter.

CopyTerminal's single-version policy permits requiring PowerShell 7 rather than maintaining two execution implementations. Any missing-runtime behavior must be explicit and actionable.

Do not uninstall Windows PowerShell, which is an operating system component.

Migration verification must cover:

- PowerShell parser compatibility.
- Native executable argument quoting.
- Paths containing spaces and non-ASCII characters.
- Script encoding and output encoding.
- Native exit codes.
- PowerShell terminating and nonterminating errors.
- Structured diagnostic records.
- Git command execution.
- Process cancellation.
- Timeout behavior.
- Test result detection.
- Exact Raw output capture.
- Existing Agent and Shell execution behavior.

Do not assume that modern PowerShell automatically solves interaction through redirected standard streams.

## 4. Architecture alternatives

### A. External terminal

Launch a program in a separate external Windows Terminal window.

Advantages:

- Mature terminal implementation.
- No native terminal dependency inside CopyTerminal.

Disadvantages:

- Difficult to associate the external session reliably with the active tool.
- External window ownership and lifecycle are separate.
- Existing output capture and structured diagnostics are not automatically retained.
- Cannot generally transfer an already running redirected process into the external terminal.

Not recommended as the primary architecture.

### B. Popup connected to existing redirected streams

Keep standard input available for interaction-enabled processes.

Continue collecting output through the existing execution infrastructure.

When interaction is requested, display the existing process output in a popup and forward user-entered text to the process.

Advantages:

- No additional native dependencies.
- Reuses the existing output and diagnostic architecture.
- Maintains execution identity and section ordering.
- Suitable for ordinary line-oriented interactive programs.

Disadvantages:

- Not all programs support redirected input and output.
- PowerShell host prompts and native child programs may require different handling.
- Output buffering can prevent prompts from appearing immediately.
- Cannot fully emulate terminal cursor control or full-screen console programs.

Recommended first implementation and prototype.

### C. Hidden pseudoterminal

Launch interaction-capable processes using Windows ConPTY from the beginning.

A hidden terminal renderer continuously receives terminal output. When needed, show the popup attached to the same pseudoterminal session.

Possible dependencies:

- node-pty for pseudoterminal management.
- @xterm/xterm for terminal rendering.
- @xterm/addon-fit for resizing.
- @electron/rebuild if required for Electron native module compatibility.

Advantages:

- Proper keyboard and terminal semantics.
- Supports terminal dimensions and resizing.
- Supports ANSI cursor movement and richer console programs.

Disadvantages:

- Native dependencies and Electron packaging complexity.
- Terminal presentation is not equivalent to exact separate stdout/stderr capture.
- Existing diagnostic and test result processing may need a distinct side channel.
- Terminal input, flow control and teardown require additional lifecycle management.

ConPTY must be selected when creating the process. It is not a general mechanism for attaching an already running pipe-based process to a pseudoterminal.

Investigate only if the redirected-stream prototype demonstrates significant limitations.

### D. Remain non-interactive

Preserves existing behavior and reliability, but cannot satisfy the interactive execution requirement.

Retain ordinary non-interactive execution as a deliberate supported behavior even after introducing interaction.

## 5. Proposed user interface

Add an Interactive action associated with the currently running execution.

When opened, display a non-modal popup containing:

- Execution mode.
- Active section and tool identity where applicable.
- Command or script description.
- Initial execution root.
- Output produced by the active process.
- Input field and Send action.
- End input action for programs that consume stdin until EOF.
- Hide popup action.
- Terminate execution action.

The popup attaches to an existing execution identity.

Closing or hiding the popup must not silently terminate or restart the execution.

If the process remains active, the user must be able to reopen the popup.

The main workspace remains usable for inspection, but cannot start another normal execution in the same instance while the current execution is active.

A popup must never acquire control of an execution belonging to another application instance.

## 6. Interaction detection

There is no universally reliable indication that an arbitrary process is waiting for user input.

Inactivity alone is insufficient because compilation, computation, network access and ordinary waiting can produce identical observable behavior.

Use complementary mechanisms:

1. Explicit interactive execution request.
2. Manual Interactive action for the current process.
3. Conservative recognition of common input prompts.
4. Inactivity indication suggesting possible input requirements.

Only recognized prompts with sufficiently strong evidence should automatically open the popup. Inactivity alone should display an indication rather than forcibly opening a window.

Inspect incomplete output lines because prompts frequently omit a trailing newline.

Suggested future Agent syntax:

    ~~:pwsh interactive=true

This is proposed syntax, not currently implemented.

The initial prototype may require explicit activation before launch. The final feature should allow manual popup activation and best-effort automatic detection for interaction-capable executions.

Never claim that a process is definitely waiting for input solely because it has stopped producing output.

Keeping stdin open can change the behavior of programs that expect immediate EOF. Preserve an explicit non-interactive mode and determine the default through prototype testing.

## 7. Input and output handling

The main process owns the process handle and input writer.

The popup receives output and sends user input through narrowly scoped IPC operations.

Validate execution identity, sender ownership, active process state and input size before forwarding input.

A stale popup must not be able to send input to a subsequent execution.

Do not automatically submit commands, answers or confirmation prompts.

Handle stdin backpressure, write failures, EOF and process exit while input is pending.

Keep output capture independent of popup visibility.

Ordinary execution output continues to appear in the main output viewer and History.

Do not insert typed input into persistent output or History automatically. Programs may echo their input themselves, so sensitive information can still appear in captured output.

Do not automatically expose interactive transcripts or potentially sensitive input to external services.

Preserve exact Raw output where possible. Any display-only transformations must remain separate from captured source.

## 8. Execution and cancellation lifecycle

A process requiring interaction remains the active process of its original execution.

The Agent processor must not mark the tool complete merely because the popup opens or closes.

Successful process exit completes the tool normally and continues execution.

A nonzero exit code follows the existing section error policy.

An explicit process termination is a distinct interrupted outcome. It must not be reported as successful execution.

Define and test whether terminating an individual interactive tool follows the section policy or aborts the batch. Until that behavior is deliberately implemented, use conservative batch cancellation.

The main Stop button continues to cancel the complete execution.

For the redirected-stream prototype, do not claim that sending character 0x03 is equivalent to delivering a Windows console Ctrl+C event.

Do not begin later tools until process cancellation, output drainage and cleanup have settled.

Application shutdown must coordinate the popup and the active process through the existing shutdown lifecycle.

If termination cannot be confirmed, retain the execution lock and report the limitation.

## 9. Timeout behavior

Opening the popup automatically must not disable execution timeouts.

A later implementation may pause the cumulative section deadline during explicitly acknowledged user interaction.

If implemented, use a separate bounded interaction timeout and preserve the remaining section time when interaction ends.

Define how hiding the popup, multiple interaction periods, user cancellation and automatic detection affect timing.

Do not implement an unbounded automatic timeout extension based on untrusted program output.

Until timeout suspension is implemented and tested, retain existing deadlines.

## 10. History and root management

Keep the original execution and tool identity.

Record interaction lifecycle metadata separately from ordinary output.

Preserve existing History navigation and output ownership.

Do not treat user input as an Agent tool invocation.

Do not change CopyTerminal's selected root or grant root authorization when an interactive program changes its working directory.

Interaction does not provide a new root management mechanism.

Multiple application instances maintain independent processes, popups and input routing.

## 11. Smallest useful prototype

Use an isolated temporary directory and a small Python calculator or equivalent test program.

The program should:

- Print an initial message.
- Request two numbers.
- Request an operation.
- Print a result.
- Request another operation or exit.
- Return a known exit code.

First verify bidirectional communication without Electron UI.

Test the actual PowerShell bootstrap, not just a Python process spawned directly from Node.

Verify that prompts without trailing newlines appear and that input reaches the native child program.

Verify that execution continues with a subsequent command in the PowerShell script.

Then repeat inside an Agent batch and verify that later tools execute exactly once, only after the interactive tool finishes.

Also test silent input waits, slow calculations, ordinary non-interactive commands, EOF, invalid input, process exit while entering input and cancellation.

Do not introduce production dependencies until the prototype establishes their necessity.

## 12. Proposed follow-up tasks

17A - Modern PowerShell runtime migration.

17B - Bidirectional process communication prototype.

17C - Interactive popup connected to the original execution.

17D - Explicit interaction requests, manual activation and prompt detection.

17E - Interaction lifecycle, cancellation, deadlines, History and multi-instance regression testing.

17F - Conditional ConPTY feasibility investigation if redirected streams cannot satisfy practical requirements.

Task 18 remains the final integration and regression task.

These are proposed follow-up tasks. Task 17 itself remains a research and design task.

## Implemented lifecycle decisions

Tasks 17A through 17E implemented the redirected-stream approach using PowerShell 7.6 LTS. The following implementation decisions supersede conflicting provisional recommendations in the original design:

- Auto is the default input policy. Non-interactive remains an explicit override.
- Prompt recognition is heuristic. It never automatically submits input, cancels execution or suspends a deadline.
- Echo & record input defaults to enabled. Recorded answers appear in the interactive transcript and Processed output, but not as synthetic input in Raw output. Users can disable recording before sensitive input.
- Terminate tool cancels only the active Agent process tool. After termination settles, its section error policy determines continuation. Individual termination contributes an interrupted tool and a nonzero batch result.
- Stop run cancels the entire execution regardless of section policy.
- Finite Agent deadlines can be explicitly suspended. Suspension preserves execution time, consumes a cumulative 15-minute allowance per section and automatically expires. Input closure, termination and tool completion release suspension; hiding the popup does not.
- History retains up to 16 relevant interaction transcripts per run, each bounded to 65,536 UTF-16 code units. Archived transcripts are read-only and independent of normal output budgets and live process capabilities.
- The implementation remains pipe-based. ConPTY and persistent terminal sessions have not been introduced.

Task 17E records the implementation, automated regression results and manual acceptance evidence in 17E-interactive-execution-lifecycle.md.

Task 17F concludes that the existing redirected-stream implementation satisfies the demonstrated practical requirements. ConPTY implementation is deferred until a concrete required workflow establishes its necessity. See 17F-conditional-conpty-investigation.md.

## 13. Recommendation

Migrate to modern PowerShell independently, then prototype interactive communication using existing process pipes.

Prefer a non-modal popup attached to the active Shell or Agent operation.

Do not introduce a separate persistent interactive PowerShell mode as the primary solution.

Preserve the original process, execution sequence, diagnostics, output ownership, root management and cancellation guarantees.

Add ConPTY only if the simpler architecture proves insufficient.

## 14. Development environment investigation

Observed on November 29, 2026:

- Windows PowerShell 5.1.26100.9818, Desktop edition.
- Current executable: Windows System32 WindowsPowerShell v1.0 powershell.exe.
- PowerShell 7 was not detected through command discovery.
- Node.js 22.14.0.
- npm 10.9.2.
- Electron 45.4.1.
- Windows Package Manager is available.

Production PowerShell executable selection currently occurs in:

- shell/index.js
- agent/tools/process-tool.js
- shell/diagnostics.js

The migration must centralize runtime selection and ensure that execution and syntax diagnostics use the same validated interpreter.

The investigation introduced no production dependencies or runtime changes.

## 15. References

Microsoft PowerShell support lifecycle:
https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle

Microsoft PowerShell migration guide:
https://learn.microsoft.com/powershell/scripting/whats-new/migrating-from-windows-powershell-51-to-powershell-7

Microsoft PowerShell behavioral differences:
https://learn.microsoft.com/powershell/scripting/whats-new/differences-from-windows-powershell

Microsoft ConPTY documentation:
https://learn.microsoft.com/windows/console/creating-a-pseudoconsole-session

node-pty:
https://github.com/microsoft/node-pty

xterm.js:
https://xtermjs.org/