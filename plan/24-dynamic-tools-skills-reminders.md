# Task 24 - Dynamic tools, skills and contextual reminders

Status: Planned.
Recorded: 2026-12-04.

## Motivation

CopyTerminal currently provides a fixed collection of built-in Agent tools, documentation and reusable prompts.

The next major extension should allow the LLM and user to develop reusable capabilities, selectively retrieve additional instructions and receive contextual feedback when existing capabilities are overlooked or misused.

The three related systems are:

- Dynamic tools: reusable executable capabilities.
- Skills: progressively retrievable instructions and optional associated tools.
- Contextual reminders: conditional guidance attached to execution output.

Implement the systems on shared infrastructure where appropriate, without unnecessarily coupling their individual responsibilities.

This task records requirements and proposed architectural directions. Exact interfaces, invocation names, metadata formats and UI behavior require further design and source inspection before implementation.

## 24A - Shared extension infrastructure

### Storage and configuration

Provide independently configurable storage roots for tools, skills and reminders through the application Menu.

- Extension storage is independent of the currently selected project root.
- Default locations must not be the selected project root.
- Selecting or switching an execution root must not implicitly change extension locations.
- Use appropriate application-owned, user-specific default locations.
- Support user-selected directories on Windows and Linux.
- Preserve existing files when changing storage locations.
- Configuration must be persistent and compatible with multiple independent application instances.

A project may optionally use project-specific extension storage if the user explicitly configures it. Opening a project must not automatically activate code from that project.

### Discovery

Discover extensions recursively through organizational directories.

Once an extension boundary is recognized, do not recursively discover additional extensions of the same type inside its implementation directory.

Support creation, modification, removal and renaming while the application is running.

Discovery and validation must not require restarting CopyTerminal.

Investigate filesystem watching, debounced refresh, explicit reload controls and reliable fallback behavior. Do not rely exclusively on filesystem watcher events.

Detect malformed, incomplete or conflicting extension definitions and provide useful diagnostics.

A partially written extension must not become executable.

### Identity and registration

Define stable extension identities independent of transient UI state.

Resolve duplicate identifiers deterministically. Prefer reporting conflicts over silently overriding existing tools.

Dynamic tools must not silently replace built-in tools or reserved protocol directives.

Define how extensions bundled with skills are registered, identified and displayed.

Shared discovery infrastructure should distinguish:

- Organizational directories.
- Extension boundaries.
- Implementation files.
- Invalid or incomplete extensions.
- Disabled and untrusted extensions.
- Platform-unavailable extensions.

### Trust and execution boundaries

Discovery must not execute extension implementation code.

Read and validate declarative metadata without importing or evaluating executable modules in the application process.

Treat executable extension content as code running with potentially significant user permissions.

Investigate execution in managed child processes or isolated workers, using existing cancellation and execution infrastructure where applicable.

Process isolation alone is not a security sandbox.

Separate extension storage permissions from ordinary project-root authorization.

The ability to write a tool must not implicitly grant arbitrary filesystem access or automatically grant additional root permissions.

Define an explicit trust and activation model for executable extensions, including newly created, downloaded and modified implementations.

Do not silently execute an updated implementation that has not passed the applicable trust checks.

Keep discovery, validation and activation separate.

### Lifecycle

A running Agent batch must not unexpectedly change tool definitions or implementation versions due to a filesystem refresh.

Investigate immutable registry snapshots and implementation identity checks for active executions.

Refresh changes safely for subsequent runs and invalidate affected diagnostics and editor representations.

Support orderly cancellation, shutdown and extension removal.

### Acceptance

- [ ] Define shared metadata and discovery contracts.
- [ ] Define persistent extension-root configuration.
- [ ] Define extension identities and collision handling.
- [ ] Define extension trust and activation policies.
- [ ] Verify recursive discovery and extension boundaries.
- [ ] Verify live refresh without restart.
- [ ] Verify safe multi-instance configuration behavior.
- [ ] Verify incomplete and malformed extension handling.
- [ ] Verify active execution consistency during extension changes.
- [ ] Verify Windows and Linux filesystem behavior.

## 24B - Dynamic tools

### Goal

Allow the LLM to write reusable tools according to a documented interface, save them in the configured tool storage location and use them without restarting CopyTerminal.

The user must also be able to install, inspect, edit, disable and remove dynamic tools.

### Proposed directory structure

    toolFolder/
        tool1/
            help.md
            toolfiles
        tool2/
            ...
        subfolder/
            tool3/
                ...
        tool5/
            ...
            tool6NotValid/
                ...

Tool directories may exist inside organizational subfolders.

Tools cannot be nested within other tools. Once tool5 is recognized as a tool, its descendants are implementation content. tool6NotValid must not be independently registered.

Use an explicit, documented marker or metadata contract to recognize tool boundaries. The presence of arbitrary Markdown or script files alone must not accidentally register a tool.

### Tool definition

Design a declarative tool definition that specifies the information needed for discovery and editing without executing implementation code.

Investigate:

- Unique invocation name.
- Description and authoritative Help.
- Argument definitions, types and validation.
- Inline or fenced payload requirements.
- Supported platforms and external dependencies.
- Implementation entry point and runtime.
- Execution capabilities and applicable permissions.
- Output classification.
- Optional rendering information.

A dynamic tool should contain its own help.md.

Prefer a generic schema-driven editor where possible. Do not require every generated tool to implement its own custom renderer.

Do not permit arbitrary extension UI code to execute inside the privileged application renderer by default.

### Tool authoring

Provide documented operations through which the LLM can create and modify extensions outside the current project root.

Investigate dedicated extension-management tools rather than weakening existing project file-tool containment.

Creation and modification should support guarded edits, validation and read-back verification.

Support preparing a complete tool before activation, so multiple implementation files can be created without exposing an incomplete executable definition.

The LLM must be able to inspect authoritative instructions for creating dynamic tools.

A tool creation workflow should include:

1. Inspect the available tool-definition contract.
2. Create the required metadata, implementation and Help files.
3. Validate the complete extension.
4. Apply the defined trust and activation policy.
5. Refresh discovery.
6. Verify that the tool is available.
7. Test actual tool behavior.

### Agent integration

Integrate dynamic tools with the existing Agent infrastructure:

- Parsing and invocation validation.
- Built-in Help and tool discovery.
- Raw, Tools and Grid representations.
- Syntax highlighting and live diagnostics.
- Structured execution results.
- Section error policies and output limits.
- Execution monitoring and cancellation.
- Interactive input where applicable.
- History and output navigation.
- Platform availability.

Preserve exact source round-tripping.

Define behavior when an old History entry references a tool that has changed or been removed.

Do not silently execute a different implementation when restoring historical instructions.

Support native Windows and Linux tool implementations and shared cross-platform implementations.

Reuse existing execution contracts instead of introducing a second independent Agent executor.

Dynamic execution tools must not become available in Hotfix merely because they exist in the Agent registry.

### Acceptance

- [ ] Document the dynamic tool definition and implementation interface.
- [ ] Implement guarded tool-authoring operations.
- [ ] Integrate dynamic registration with the Agent parser.
- [ ] Integrate dynamic Help and tool listings.
- [ ] Integrate schema-driven editing and validation.
- [ ] Integrate execution results and output processing.
- [ ] Integrate monitoring, cancellation and applicable input policies.
- [ ] Verify live creation, modification and removal.
- [ ] Verify nested organizational directories and invalid nested tools.
- [ ] Verify name conflicts and unavailable dependencies.
- [ ] Verify Windows and Linux tool execution.
- [ ] Verify History behavior when tools change.
- [ ] Verify that existing built-in tools remain unaffected.

## 24C - Skills

### Goal

Provide reusable instructions, knowledge and workflow templates that can be selectively supplied to the LLM.

Skills primarily consist of prompts rather than executable code.

A skill may optionally contain dynamic tools related to its subject.

### Proposed directory structure

    skillsFolder/
        skill1/
            LOD2.md
            LOD1.md
            LOD0.md
        skill2/
            LOD2.md
            LOD1.md
            LOD0.md
        skillTogetherWithTools/
            LOD2.md
            LOD1.md
            LOD0.md
            tool1/
                help.md
                toolfiles

Support ordinary organizational directories containing skills where useful.

Define an explicit skill boundary and rules for discovery of associated tools.

Associated tools must use the dynamic tool infrastructure from Task 24B, not a separate execution implementation.

### Levels of detail

LOD2.md:

- The absolute minimum useful discovery description.
- As compact as possible.
- Identifies the skill and the situations where it may be relevant.
- Suitable for listing the existence of many skills in the LLM context.

LOD1.md:

- An intermediate description.
- More detailed than LOD2 but substantially smaller than LOD0.
- Explains the skill's capabilities, scope and relevant conditions.
- Allows the LLM to decide whether the full skill is required.

LOD0.md:

- The complete skill prompt.
- Contains the actual instructions, procedures, constraints and examples.
- Loaded when the skill is needed.
- May describe associated dynamic tools and external prerequisites.

Do not automatically load all full skill prompts.

Investigate useful size recommendations and limits for each LOD without forcing unnecessary duplication.

### Manual activation

Provide a UI through which the user can discover, search, inspect and select skills.

Allow the user to attach selected skill content to the output returned to the LLM.

Support selection of the desired LOD.

Manual activation must not require executing an ordinary project command.

Keep manually attached context distinguishable from original process output.

Define how manual attachments interact with copied output, History, Raw/Processed views and editable output fragments.

Do not alter an existing execution's immutable original transcript when adding context.

### LLM-driven activation

Provide dedicated operations for:

- Listing available skills using compact descriptions.
- Searching for relevant skills.
- Retrieving a specific skill at a requested LOD.
- Discovering associated tools.

Exact invocation names remain open.

Teach the LLM when to discover and retrieve skills through concise SystemPrompt additions and authoritative Help.

The LLM should be encouraged to retrieve skills when:

- Entering an unfamiliar workflow.
- Working with an external application or service.
- Performing a specialized task.
- Repeating an operation with a known reusable procedure.
- Refreshing instructions that may no longer be present in its context.

CopyTerminal does not directly observe the complete LLM conversation or its internal context retention. Do not claim to know which instructions the model remembers.

Investigate bounded skill suggestions and retrieval tracking without suppressing a legitimate explicit request to reload a skill.

### Combined skills and tools

A GitHub skill is a useful motivating example.

Its prompt files could describe repository workflows, authentication handling, publication practices and associated tools.

Bundled dynamic tools could provide reusable GitHub CLI operations.

Loading a skill must not automatically execute its associated tools.

Associated executable tools remain subject to normal discovery, validation, platform checks and trust policies.

### Acceptance

- [ ] Define skill metadata and directory boundaries.
- [ ] Implement LOD2, LOD1 and LOD0 retrieval.
- [ ] Implement compact skill listings.
- [ ] Implement skill search.
- [ ] Implement manual skill attachment.
- [ ] Integrate context attachments with copied output and History.
- [ ] Implement LLM-driven skill retrieval operations.
- [ ] Support skills containing dynamic tools.
- [ ] Verify live skill refresh without restart.
- [ ] Verify bounded context consumption.
- [ ] Verify explicit skill reloading.
- [ ] Add a practical combined skill-and-tool example.

## 24D - Contextual reminders

### Goal

Detect situations where the LLM appears to have forgotten or overlooked existing CopyTerminal capabilities.

Attach appropriate guidance to returned output so the model can correct its subsequent behavior.

### Proposed directory structure

    reminderRoot/
        reminder1/
            reminder.md
            filesToDetectIfItsNeededRightNow
        reminder2/
            reminder.md
            ...

Reminders should be independently discoverable and configurable.

A reminder definition contains its guidance and the information or implementation needed to determine when that guidance is relevant.

Exact detector interfaces remain open.

### Detection

Prefer deterministic local detection using available application context.

Investigate detection using:

- Parsed Agent invocations.
- Native script source and syntax trees.
- Tool arguments and payloads.
- Structured execution outcomes.
- Recent run and failure history.
- Available tools and skills.
- Git tracking information.

Detection should not assume access to the full ChatGPT conversation.

Do not automatically send source code, execution output or other project data to an external model for classification.

Prefer declarative detection rules for straightforward patterns.

If executable detectors are required, subject them to explicit trust policies, bounded execution and appropriate isolation.

A detector must not execute the inspected script to determine what the script does.

### Initial motivating example

The LLM uses PowerShell or Bash blocks to write or modify files even though dedicated file tools could express the intended operation.

Detect likely unnecessary bypasses of:

- write
- replace
- overwrite-lines
- patch

Attach a reminder recommending the appropriate guarded file operation.

Do not assume that every native file operation is misuse. Complex transformations, generated artifacts and operations outside the dedicated tools' expressive capabilities can legitimately require native scripts.

### Further reminder candidates

- Repeatedly reading excessive portions of files.
- Repeated inspection without implementation progress.
- Missing safeguards on applicable file modifications.
- Repeated use of inefficient or inappropriate commands.
- Forgetting a relevant existing tool.
- Overlooking a relevant specialized skill.
- Continuing dependent operations after a failure.
- Repeatedly neglecting commit checkpoints.

These are candidate detectors, not mandatory first-release implementations.

### Delivery and noise control

Reminders are advisory by default.

Do not silently modify or block an Agent batch based on heuristic detection.

An advisory reminder must not independently change an otherwise successful execution into a failure.

Attach reminders as clearly identified contextual guidance, separate from actual tool and process output.

Investigate:

- Per-run deduplication.
- Cross-run cooldowns.
- Prioritization when several reminders match.
- Maximum reminder count and output size.
- Global enable/disable.
- Individual reminder enable/disable.
- Manual dismissal or suppression.
- Explanation of why a reminder was triggered.

Do not allow excessive reminders to consume the useful output budget.

A reminder should not modify execution History retroactively.

### Safety and reliability

Detector failures must not break ordinary Agent execution.

Detection must remain responsive and bounded for large scripts and outputs.

Use existing parsed structure and syntax-analysis infrastructure where appropriate.

Do not introduce a requirement for network access.

Do not describe reminders as a security enforcement mechanism.

Distinguish trusted user-configured guidance from untrusted tool output and discovered third-party content.

### Acceptance

- [ ] Define reminder and detector interfaces.
- [ ] Implement configurable reminder discovery.
- [ ] Implement bounded detection and evaluation.
- [ ] Implement clearly identified output attachments.
- [ ] Implement deduplication and cooldowns.
- [ ] Implement reminder configuration controls.
- [ ] Implement the native-script file-tool reminder.
- [ ] Test legitimate native file operations for false positives.
- [ ] Verify malformed and failing detector handling.
- [ ] Verify that reminders do not alter execution outcomes.
- [ ] Verify live reminder refresh without restart.
- [ ] Verify Windows and Linux detection behavior.

## 24E - Final integration

### End-to-end workflow

Demonstrate the complete extension lifecycle:

1. The LLM discovers a specialized skill.
2. It inspects the intermediate skill description.
3. It retrieves the full skill instructions.
4. It discovers an associated dynamic tool.
5. The user executes a batch using that tool.
6. The LLM creates or modifies a reusable tool through the defined authoring workflow.
7. The updated tool becomes available without restarting CopyTerminal.
8. A later inefficient operation triggers an appropriate reminder.
9. The reminder encourages use of the existing capability.

### Documentation

Keep built-in Help authoritative.

Document extension creation for both human users and LLMs.

Update the SystemPrompt without exceeding its normalized 8000-character limit.

Use compact discovery instructions instead of embedding every tool definition, skill or reminder into the SystemPrompt.

The current prompt has limited remaining capacity. Reorganize or compact it when necessary rather than simply appending large new sections.

Add example extensions suitable for public distribution without credentials, machine-specific paths or private user information.

### Verification

- [ ] Complete Windows and Linux automated regression.
- [ ] Verify live extension authoring in the real application.
- [ ] Verify manual and LLM-driven skill retrieval.
- [ ] Verify contextual reminder delivery.
- [ ] Verify active-run consistency during extension refresh.
- [ ] Verify extension trust and permission boundaries.
- [ ] Verify History and exact editor source preservation.
- [ ] Verify cancellation and application shutdown.
- [ ] Verify multi-instance extension configuration.
- [ ] Update Help, README, CLI documentation and SystemPrompt.
- [ ] Review all changes and known limitations.
- [ ] Obtain explicit commit authorization.

## Open design decisions

- Exact default extension-root locations.
- Whether roots can contain multiple configured directories.
- Metadata and extension manifest formats.
- Namespace strategy for independently installed and skill-bundled tools.
- Supported implementation languages and dependency management.
- Trust approval and activation UX for generated executable code.
- Whether trusted extensions require explicit approval after implementation changes.
- Generic schema-driven tool rendering versus specialized rendering extensions.
- Whether skills can be grouped, nested or depend on other skills.
- How manual context attachments appear in copied output and History.
- Reminder detector language and declarative rule format.
- Scheduling of detection before, during or after execution.
- Reminder cooldowns, priorities and output budgets.
- How to expose associated skills when a dynamic tool is discovered.

Resolve these decisions incrementally during the corresponding implementation phases.

Do not implement speculative features solely because they appear in this planning document.