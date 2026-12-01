# 17D - Interaction activation and prompt detection

Status: Complete

Dependencies: 17A, 17B, 17C.

## Objective

Ordinary Shell and Agent execution should support interaction without requiring the user to select an Interactive checkbox before launching a program.

The original process must remain running. Interaction must never require automatically rerunning the command.

## Detection policy

- Observe actual process output independently of output compression and budgets.
- Recognize common input labels, questions and confirmation prompts.
- Support prompts split across output chunks and prompts without final newlines.
- Ignore ANSI styling during recognition.
- Require a short quiet interval after a recognizable prompt.
- Do not interpret inactivity alone as evidence of an input request.
- Do not interpret locally echoed user input as a program prompt.
- Cancel pending detection when input is submitted, stdin closes or the process finishes.
- Detection is advisory and does not send input or alter execution.
- Unknown or silent input requests remain accessible through manual Interaction controls.

## Activation policy

The popup should remain hidden during ordinary execution.

A recognized prompt may automatically open the popup. Manual access must remain available for interaction-capable processes.

User dismissal must prevent unwanted repeated automatic opening. Exact behavior across successive process tools should be verified.

## Transport policy

Automatic interaction requires preparing the original process for input before launch.

The standard bootstrap preserves existing PowerShell diagnostic semantics but may buffer native partial prompts.

The native interaction bootstrap exposes native partial prompts but uses strict PowerShell error handling by default.

Leaving stdin open may affect EOF-dependent programs.

The final default transport and stdin policy must explicitly address these trade-offs. Do not silently change existing diagnostic guarantees or automatically submit EOF based on inactivity.

## Verification

- Python calculator with repeated prompts, Unicode, stderr and empty input.
- Pip uninstall confirmation, including declining and accepting.
- Ordinary silent and long-running commands do not unnecessarily open the popup.
- Prompts remain observable with zero processed-output budget.
- Manual interaction remains available when detection misses a prompt.
- Natural continuation, cancellation and existing error policies remain reliable.
- No new dependencies unless justified.

## Implemented prompt detection

Prompt recognition uses a bounded 2,048-character output tail and a 400-millisecond quiet interval. It recognizes common input labels, questions, credential labels and confirmation formats.

ANSI styling is ignored during recognition. Original output remains unchanged.

Detection observes actual process output, not locally echoed input. It cancels pending recognition on input submission, EOF and process completion.

Each process produces at most one automatic prompt notification. Recognition is heuristic and does not establish that the process is actually waiting for input.

All 43 focused tests and all 20 existing popup browser checks passed in the initial detector implementation.

## Prompt-driven popup activation

Interaction-capable processes now start with the popup hidden. Their Interaction button remains available immediately.

A detected prompt opens the popup only while the original process remains active and its stdin is open.

Hiding the popup suppresses automatic reopening for that process. Manual reopening preserves the current transcript and draft input.

A subsequent process starts hidden with independent input and dismissal state. Its detected prompt may open the popup normally.

Finished processes automatically hide the popup while retaining their final transcript. The user can reopen that transcript manually. Closing stdin alone does not hide the popup because the process may still produce output or require cancellation.

The activation checkbox remains temporary until the default transport and stdin policy is established.

Credential recognition does not guarantee automatic protection of sensitive input. Users should continue to disable local echo before entering secrets.

## Default activation implementation

The temporary activation checkbox is replaced by an execution input policy selector.

Auto is selected by default when the workspace opens. The user can execute ordinary commands without first enabling interaction.

Auto selects the direct native transport and leaves stdin available for Shell and Agent pwsh/exec. The popup remains hidden until a likely prompt is recognized or the user manually opens it.

Non-interactive explicitly selects the standard transport and immediate stdin closure. The selected policy is captured before execution preparation and locked while preparing or running.

The policy applies to the whole run. It is not persisted across application restarts. Git retains its standard behavior.

The application IPC defaults to automatic interaction when its optional nativeInteraction argument is omitted. Invalid nonboolean values remain rejected.

The underlying execution modules retain explicit transport selection, allowing both supported policies to be tested independently.

### Deliberate trade-offs

- Auto changes default unhandled PowerShell error behavior to Stop.
- Explicit error preference overrides can affect detection of nonterminating errors.
- Programs expecting EOF may wait until the user sends EOF or selects Non-interactive for a future execution.
- Unknown or silent input requests may require manual Interaction access.
- Native programs may buffer output internally when connected to pipes.
- No automatic input, EOF, restart or cancellation is inferred from inactivity.
- No automatic timeout suspension is introduced.
- Per-tool transport selection inside mixed Agent batches is not yet implemented.

These differences are described in the workspace selector tooltip, CLI documentation and tool Help.

The prompt-driven activation regression run passed all 44 focused tests, 23 popup checks and 32 workspace checks.

## Manual default-activation acceptance

Tested December 1, 2026 using the restarted application with Auto selected by default.

- Python calculator completed through Shell and Agent.
- Original PowerShell scripts and subsequent Agent tools continued normally.
- An ordinary ten-second calculation completed without automatically opening the popup.
- An unrecognized input prompt was handled using manual Interaction access.
- Non-interactive execution delivered immediate EOF.
- A real pip uninstall confirmation was declined, preserving the installation.
- A second uninstall confirmation was accepted, removing the package.
- Colorama was reinstalled and version 0.4.6 was verified.
- All manual executions returned exit code zero.

The preceding automated regression run passed all 1,193 tests, including 107 focused prompt and communication tests, 24 popup checks and 32 workspace checks.

The user reported three remaining usability issues:

- Ordinary output concatenates prompts because submitted input line endings are only represented in the interactive transcript.
- The Agent input-view selector overlaps the execution toolbar controls.
- The terminal should hide automatically when its attached process finishes.

These issues must be addressed before completing task 17D. Raw process output must remain exact, and locally echoed input must not automatically be included in ordinary output.

## Responsive toolbar and interaction completion

The rigid three-column execution toolbar is replaced by wrapping flex groups. Controls can occupy additional rows rather than overlapping. Stop remains accessible even when the Agent input view selector is visible.

All 26 popup and toolbar browser checks and all 32 existing workspace browser checks passed after this layout change.

The completed interaction popup hides automatically. Its final transcript remains manually accessible until the next process replaces it or a new execution clears it.

## Processed interaction line boundaries

Ordinary Raw output retains the original emitted text.

The initial formatting implementation inserted only synthetic line endings into Processed output. Manual Python acceptance confirmed the improved formatting, but the user identified missing submitted answers as an important loss of execution context.

Echo & record input is therefore enabled by default and includes submitted lines in both the interactive transcript and Processed output. Recorded input is retained through existing Processed History and clipboard operations.

When recording is disabled, no submitted input content enters the ordinary output pipeline. An unfinished Processed output line still receives a synthetic CRLF. Already completed lines and repeated unrecorded submissions without intervening output do not receive redundant line endings.

The submission notification is synchronous with write submission rather than asynchronous acknowledgement, preserving ordering relative to subsequent program output. It carries input content only when recording is explicitly enabled.

Acceptance by the writable stream is not proof of consumption by the program. A later asynchronous failure may leave the recorded submission or formatting newline, while the actual input operation still reports failure.

The recording preference is captured per submission. Disabling it is not retroactive. Programs can independently echo their own input even when recording is disabled.

Agent recorded input and synthetic line endings enter the existing output splitter, compression, line limit, budget and ownership pipeline. They are excluded from Raw output counts and test-result capture.

This is line-oriented transcript formatting, not full terminal emulation. Complete ANSI control sequences are ignored when identifying partial lines, but arbitrary cursor movements and split control sequences are not fully interpreted.

## Deferred

Timeout suspension, individual tool termination and interactive History integration belong to task 17E.

Full terminal emulation remains conditional task 17F.

## Final verification

Completed December 1, 2026.

Automated verification:

- All 16 prompt recognition tests passed.
- All 59 focused input, session and interaction formatting tests passed.
- All 97 output processing, ownership, History navigation and test-result regressions passed.
- All 26 Electron popup and toolbar checks passed.
- All 32 existing Electron workspace checks passed.
- The complete regression suite passed all 1,212 tests.
- All 33 operations in the final implementation batch succeeded.
- Git diff validation passed.

Manual acceptance:

- Automatic Python interaction worked in Shell and Agent.
- Ordinary silent calculation completed without automatically opening the popup.
- Unknown input prompts were handled through manual Interaction access.
- The Non-interactive override delivered immediate EOF.
- Real pip confirmation prompts supported both declining and accepting uninstallation.
- Package reinstallation and version verification succeeded.
- The final Python calculator test included entered answers in copied Processed output, calculated the expected result and continued the original PowerShell script.
- The user accepted the revised output behavior.

The responsive toolbar and automatic popup dismissal were additionally verified through Electron browser tests.

## Remaining limitations

- Prompt recognition is heuristic and cannot establish that an arbitrary process is waiting for input.
- Auto leaves stdin available and uses strict PowerShell error handling by default.
- EOF-dependent programs may require explicit EOF or the Non-interactive execution policy.
- Input policy applies to the whole run.
- Programs requiring a genuine terminal remain outside the guaranteed support scope.
- Programs that echo their own input may duplicate locally recorded answers.
- Disabling input recording is not retroactive and cannot prevent a program from independently printing submitted input.
- Recorded submissions may remain visible if their asynchronous pipe write subsequently fails.
- Processed output budgets can omit recorded interaction content.

Task 17E will address interaction lifecycle, timeout handling, individual tool termination and History retention independently of the ordinary Processed output budget.

No new npm dependencies were introduced. Existing nonfatal mock IPC and Git line-ending warnings remain.

## Commit

Add automatic interaction activation and prompt detection