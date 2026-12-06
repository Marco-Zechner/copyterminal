# Task 27 - Guide Prompt and compact project instructions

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
- [ ] 27D - Selected automated Windows/WSL Linux regressions passed, including 100 workspace browser scenarios on each platform. Native Windows clipboard acceptance, application restart and updated project prompt installation confirmed. Native Linux desktop acceptance remains pending.
- [ ] 27E - Integrate future dynamic tools, skills and reminders into guidance discovery.

Implement 27A through 27D after the current management-tool integration and before continuing Task 24B.5.

Revisit 27E during final extension integration.

## Acceptance

- [ ] One click copies the complete guide.
- [ ] Success is reported only after clipboard copying succeeds.
- [ ] Failure does not report success.
- [ ] Guide contains the correct running version and runtime capability information.
- [ ] Guide is usable at the beginning of a conversation and after behavioral drift.
- [ ] Copying does not modify input, output, History, Find state or execution state.
- [ ] Existing clipboard operations remain correctly serialized.
- [ ] The compact SystemPrompt directs the LLM to Guide Prompt and authoritative Help.
- [ ] Examples are verified against the actual Agent and Hotfix protocols.
- [ ] The application works on Windows and Linux.
- [ ] User is informed when the application must restart and the project SystemPrompt must be replaced.