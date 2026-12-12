# Task 27 - Guide Prompt and compact project instructions

Status: Implementation complete. Windows and WSL Linux automated verification and earlier native Windows Guide Prompt acceptance passed. Native Linux desktop acceptance remains pending.
Updated: 2026-12-12.

## Motivation

The persistent project SystemPrompt is constrained to 8000 characters and has become increasingly difficult to extend.

The user reports inconsistent adherence to project instructions, particularly in new conversations. A directly supplied guide should make the intended collaboration workflow easier to establish and reintroduce when the LLM drifts.

The guide cannot guarantee model compliance. Application-side validation, authorization and execution safeguards remain authoritative.

## User-approved design

Add a button named Guide Prompt beside Find in the main toolbar.

Clicking the button copies a comprehensive LLM guide directly to the system clipboard.

The button is not an output view and does not print the guide into the execution transcript.

The copied text can be pasted or attached to a new or ongoing conversation.

Preserve current input, output, History, execution state, mode, root selection and Find state. Provide success or failure feedback without creating an execution entry.

Respect existing clipboard-operation serialization and shutdown behavior.

## Instruction architecture

### SystemPrompt

Rewrite plan/SystemPrompt.txt as compact persistent instructions.

Use a concise outline of the expected collaboration workflow, essential safety rules, Agent batch format and directions for retrieving authoritative details.

Explicitly explain the purpose of Guide Prompt and how to obtain exact tool contracts through Help.

Avoid duplicating detailed tool specifications in the SystemPrompt.

The normalized LF representation must remain at most 8000 characters. Use the available budget to communicate the expected workflow, essential constraints, tool-selection strategy, and where and when to retrieve additional information. Do not artificially reserve capacity or minimize the prompt at the expense of effective guidance. Detailed examples, troubleshooting and complete tool specifications remain available on demand through Guide Prompt and Help.

### Guide Prompt

Maintain the detailed guide as a bundled application text resource.

Use one guide for both initial onboarding and correcting drift during an ongoing task.

The opening should explicitly instruct the LLM to apply the guide to subsequent collaboration without discarding existing user decisions, verified results or unfinished work.

Include:

- Roles of the user, LLM and CopyTerminal.
- Correct Agent and Hotfix protocol usage.
- Nested Markdown fence examples.
- Inspection before editing and guarded file modifications.
- Root verification and explicit authorization.
- Native Windows and Linux execution differences.
- Tool discovery and authoritative Help retrieval.
- Correct interpretation of structured failures, skipped operations, cancellation and timeout.
- Recovery after failed or partially applied batches.
- Raw and Processed output, compression and truncation.
- Efficient inspection and regression testing.
- Restart, prompt installation, commit and push authorization.
- Correct communication of planned, executed, verified and unverified work.
- Common failure examples and their corrections.
- Extension discovery and user-controlled activation as those features become available.

Avoid imposing an arbitrary 8000-character limit on the detailed guide. Keep it focused enough to remain useful within the LLM context window.

### Help

Built-in Help remains authoritative for exact tool invocation contracts.

Do not turn Guide Prompt into a separately maintained complete copy of every tool specification.

Prefer concise examples and explicit Help retrieval instructions.

### Runtime metadata

Include the actual running application version, supported platform and relevant current runtime capabilities.

Generate capability information from authoritative application registries rather than a separate hardcoded tool list.

Do not advertise discovered but unapproved dynamic implementations as executable tools.

Do not include the previous execution transcript or unrelated user files in the copied guide.

The current working directory must still be verified through actual run metadata and root guards.

## Implementation sequence

- [x] 27A - Guide resource and prompt-generation contract.
- [x] 27B - Clipboard integration and Guide Prompt toolbar button.
- [x] 27C - Compact SystemPrompt rewrite and documentation.
- [ ] 27D - Automated Windows/WSL Linux regression and native Windows acceptance passed; remaining native Linux desktop acceptance is open.
- [x] 27E - Integrate dynamic tools, skills and reminders into guidance discovery.

## Implementation and verification record

The original 27D checkpoint passed selected Windows/WSL Linux regression, including 100 workspace browser scenarios per platform. Native Windows clipboard acceptance, application restart and installation of the then-current SystemPrompt were confirmed.

Task 24 extended the bundled Guide Prompt, SystemPrompt and authoritative Help with extension discovery, user-controlled approval, progressive Skills retrieval, associated-tool references and separate contextual reminders. Commit 3705732 finalized the reminder guidance.

The 25 focused Help, Guide Prompt and clipboard-copy tests passed on Windows and WSL Linux at that checkpoint. These cover exact guide copying, clipboard success and failure handling, platform-specific capability metadata, onboarding and recovery guidance, and parser validation of Agent and Hotfix examples.

The latest complete repository regression at 8886d30 passed 2,508 tests on Windows and 2,460 on WSL Linux, with 64 and 112 platform-dependent skips respectively, zero failures or cancellations, and 121 Electron workspace scenarios on both platforms.

The current committed SystemPrompt was verified at 7,971 LF-normalized characters, within the 8,000-character limit. Installation of this latest revision into the user's ChatGPT project instructions has not been separately confirmed. A Guide Prompt cannot guarantee model adherence.

The original requirements remain authoritative. The acceptance checklist below distinguishes verified behavior from remaining manual checks and evidence review.

## Acceptance

- [x] One click copies the complete guide.
- [x] Success is reported only after clipboard copying succeeds.
- [x] Failure does not report success.
- [x] Guide contains the correct running version and runtime capability information.
- [x] Guide supports onboarding and recovery after behavioral drift; model adherence is not guaranteed.
- [ ] Complete manual verification of History and active execution preservation. Automated workspace tests already verify input, output-related workspace state, root, modes and Find preservation.
- [x] Existing clipboard operations remain correctly serialized within the application instance.
- [x] The compact SystemPrompt directs the LLM to Guide Prompt and authoritative Help.
- [x] Examples are verified against the actual Agent and Hotfix protocols.
- [ ] Complete native Linux desktop acceptance; Windows and WSL Linux automated verification passed.
- [x] User is informed when the application must restart and the project SystemPrompt must be replaced.

Production Guide Prompt copying uses the same fileClipboard.copyText operation as ordinary text copying. Text copying, registered file copying and native file reveal share the per-instance operation lock. Existing clipboard regressions verify rejection of overlapping operations, lock release after failures and asynchronous settlement before reporting success.

The workspace fixture verifies successful and failed Guide Prompt copies preserve workspace fields, root, editor modes and Find state. Its host assertions also verify that no additional Agent execution, Hotfix request or ordinary output-copy request occurs. The fixture does not independently exercise the entire History model or copying during an active execution.

The remaining native checks are included in [Native Fedora desktop acceptance](native-fedora-acceptance.md). They are not evidence of missing implementation.