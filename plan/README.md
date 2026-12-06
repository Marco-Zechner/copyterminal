# CopyTerminal Development Roadmap

This roadmap breaks the specification in raw.txt into incremental implementation tasks.

## Rules

- Treat raw.txt as the original specification.
- Read the current implementation before making changes.
- Reuse existing infrastructure wherever possible.
- Do not rewrite working functionality unnecessarily.
- Complete tasks in order unless their dependencies permit otherwise.
- Keep each implementation independently testable.
- Add regression tests for new behavior.
- Review the actual diff before committing.
- Update the corresponding task checkbox after successful verification.
- Commit each completed task separately.
- Do not push automatically.

## Phase 1 - Directory traversal

- [x] 01 - Shared traversal and Git-compatible ignore rules
- [x] 02 - Global ignore configuration UI
- [x] 03 - Optimize tree and search

## Phase 2 - Reliability and file operations

- [x] 04 - Structured tool results and failure handling
- [x] 05 - File modification safeguards
- [x] 06 - Replace tool improvements

## Phase 3 - Agent protocol and execution

- [x] 07 - Invocation syntax and parser robustness
- [x] 08 - Section directives and execution policies
- [x] 09 - Streaming output processor
- [x] 10 - Generic output compression
- [x] 11 - Output limits and truncation

## Phase 4 - New tools

- [x] 12 - Patch tool
- [x] 12.5 - Shared editor syntax highlighting
- [x] 12.6 - Unified workspace editors
- [x] 12.7 - Agent invalidation marker
- [x] 13 - Exec tool
- [x] 14 - Help tool and documentation

## Phase 5 - Application improvements

- [x] 15 - Git commit reminders
- [x] 15A - Test result detection and history summaries
- [x] 15B - Grid-based tool rendering
- [x] 15C - Duplicate execution protection
- [x] 15D - Live syntax diagnostics
- [x] 15E - Output syntax highlighting
- [x] 15F - History source navigation
- [x] 15G - Wrong-mode input detection
- [x] 16A - Persistent root folder
- [x] 16 - Multiple application instances
- [x] 16B - Controlled root management
- [x] 17 - Interactive shell investigation
- [x] 17A - Modern PowerShell runtime
- [x] 17B - Bidirectional process communication
- [x] 17C - Interactive process popup
- [x] 17D - Interaction activation and prompt detection
- [x] 17E - Interactive execution lifecycle and regression testing
- [x] 17F - Conditional ConPTY feasibility investigation (implementation deferred)

## Phase 6 - Integration

- [x] 18 - Final integration and regression testing

## Phase 7 - Additional workflow improvements

- [x] 19 - File clipboard and attachment transfer
- [x] 20 - Agent input Hotfix mode
- [x] 21 - Workspace find and replace

Tasks 19 through 21 extend the original specification with additional user-requested workflows.

Task 18 remains the integration checkpoint for the original implementation. Repeat complete regression testing and relevant manual integration checks after the additional tasks.

Tasks 01 through 21 were completed and verified as of 2026-12-03. Task 21 completed the previous additional workflow phase with 1,751 passing repository tests and successful manual integration acceptance.

## Phase 8 - Execution monitoring and recovery

- [x] 22 - [Execution monitoring and recovery](22-execution-monitoring-and-recovery.md)
  - [x] 22A - Explicit native ripgrep searches and exec restriction
  - [x] 22B - Live execution monitoring
  - [x] 22C - Explicit tool and section skipping
  - [x] 22D - Final integration and documentation

Task 22 completed on 2026-12-03 following a reported ripgrep stdin hang. The complete repository regression passed all 1,895 tests, with zero failures, cancellations or skips. Manual ripgrep, execution-monitor and skip acceptance passed. Documentation, final review and explicit commit authorization are complete.

## Phase 9 - Cross-platform Linux support

- [ ] 23 - [Cross-platform Linux support](23-cross-platform-linux-support.md)
  - [ ] 23A - Platform audit and architecture
  - [ ] 23B - Filesystem portability
  - [ ] 23C - Bash runtime and tool integration
  - [ ] 23D - Process lifecycle and interaction
  - [ ] 23E - Renderer and diagnostics
  - [ ] 23F - CLI and desktop integration
  - [ ] 23G - Cross-platform verification

Extend CopyTerminal to support native Windows and Linux execution using shared infrastructure. Use WSL for iterative Linux testing and native Fedora for final desktop acceptance.

Previously deferred investigations and optional extensions remain outside the required scope unless explicitly reopened.

Task 23 implementation and automated Windows/WSL Linux verification are complete. The implementation was committed as b39ea8f and published in v1.0.0. Native Fedora desktop and Linux file clipboard acceptance remain pending.

## Phase 10 - Extensibility and adaptive LLM guidance

- [ ] 24 - [Dynamic tools, skills and contextual reminders](24-dynamic-tools-skills-reminders.md)
  - [ ] 24A - Shared extension infrastructure
  - [ ] 24B - Dynamic tools and authoring
  - [ ] 24C - Tool review, trust and activation
  - [ ] 24D - Skills and progressive LOD retrieval
  - [ ] 24E - Contextual reminders and detection
  - [ ] 24F - Integration and verification

Allow reusable executable tools, progressively retrieved skills and contextual reminders to be discovered and updated without restarting CopyTerminal.

Extension storage remains independent of the selected project root by default. Dynamic tools require explicit user trust, content fingerprinting and reviewable source inventories. Skills and reminders use the shared discovery infrastructure without automatically activating executable code.

Task 24A shared extension infrastructure is implemented in the working tree. Configuration, discovery, metadata validation, document reading, catalogs, management IPC and extension-root Menu controls are available.

Windows and WSL Linux each passed 101 extension tests and 96 workspace browser scenarios. Eight Windows manual extension Menu checks passed.

Proceed with 24B. Keep 24A open until its remaining execution-time lifecycle and native Linux acceptance requirements are verified during subsequent phases. Dynamic execution, trust fingerprints and tool Review actions are not yet implemented.

## Phase 11 - Native file transfer usability

- [ ] 25 - [Show registered file in native file manager](25-show-registered-file.md)

Provide a file manager reveal action beside Copy file as an alternative drag-and-drop workflow.

Native Fedora testing reportedly confirmed Linux file clipboard functionality, but pasting into ChatGPT under Wayland was unsuccessful. Drag-and-drop works. The cause of the receiving application's clipboard behavior remains unconfirmed.

Task 25 is implemented and has passed complete Windows and WSL Linux regression testing. The implementation is prepared for v1.0.1. Native Fedora Show file acceptance remains pending.

## Phase 12 - Inspection and review ergonomics

- [ ] 26 - [Tree file line counts](26-tree-file-line-counts.md)

Extend tree output to show logical line counts for text files. This also supports compact, useful source inventories for dynamic tool reviews.

Task 26 is planned and has not been implemented.

## Phase 13 - Reusable LLM guidance

- [ ] 27 - [Guide Prompt and compact project instructions](27-guide-prompt.md)

Add a Guide Prompt button beside Find that copies a detailed reusable collaboration guide directly to the clipboard. Keep SystemPrompt concise and Help authoritative.

Prioritize Task 27A through 27D after completing the current management-tool integration and before continuing Task 24B.5. Complete extension-specific guidance integration alongside Task 24.

## Task workflow

1. Read the task and relevant sections of raw.txt.
2. Inspect the latest source and Git status.
3. Identify functionality that already exists.
4. Implement only the missing or incorrect behavior.
5. Run existing and new regression tests.
6. Verify relevant behavior in CopyTerminal.
7. Inspect the Git diff.
8. Mark the task complete.
9. Commit the completed task.

## Open design decisions

- Exact thresholds for common-prefix compression.
- Handling output budgets too small for complete summary metadata.
- Cancellation strategy for synchronous filesystem operations.
- Encoding support beyond UTF-8 and BOM-detected encodings.
- Whether regex replacement should become a supported feature.
- Runtime-specific behavior differences during PowerShell 7 migration.
- Default stdin behavior for interaction-capable executions.
- Interactive timeout suspension and individual tool cancellation policies.

- Whether to add optional whole-word matching, regular-expression matching and interaction transcript search (deferred after Task 21).

ConPTY implementation is deferred following Task 17F. Reopen the investigation if a concrete required workflow cannot be supported by redirected streams.

Resolve these decisions in their corresponding tasks.

Reminder: commit after completing each verified task.

## Single-version development policy

CopyTerminal has only one supported version. Backward compatibility with earlier versions is not a development requirement.

- Prefer the simplest and most appropriate design for the current version.
- Breaking changes to invocation syntax, arguments, defaults, internal contracts and configuration formats are allowed.
- Remove obsolete implementations and compatibility shims instead of maintaining multiple versions.
- Update affected tools, renderers, parsers, examples, tests and documentation together.
- Do not preserve old behavior solely for compatibility.
- Regression tests must verify current intended behavior, not obsolete contracts.
- Clearly communicate breaking changes and restart requirements.
- Continue protecting user files and configuration from unintended data loss.
