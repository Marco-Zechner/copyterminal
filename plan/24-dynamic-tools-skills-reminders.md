# Task 24 - Dynamic tools, skills and contextual reminders

Status: Implementation complete. Automated Windows and WSL Linux regression and native Windows core extension acceptance passed. Remaining manual platform checks are recorded below.
Recorded: 2026-12-04.
Updated: 2026-12-11.

## Final implementation and acceptance record

The original requirements and design investigations below are retained as the historical development plan. This section records the actual verified implementation and remaining acceptance limitations rather than treating every historical planning checkbox as a completed test.

### Implemented capabilities

- Independently configurable Tools, Skills and Reminders roots, recursive discovery, manifest validation, collision detection and persistent shared configuration.
- Dynamic Node.js tools with declarative invocation schemas, live registry discovery, rendered editors, authoritative Help, Review inventories, explicit user-controlled approval, fingerprint invalidation and verified temporary execution bundles.
- Progressive Skills discovery and retrieval through LOD2, LOD1 and LOD0, manual context attachments, immutable historical document snapshots and descriptive associated-tool references.
- Shared executable identity and authorization across standalone and skill-associated tools.
- Contextual reminders using application-owned bounded detectors, persistent enable settings and cooldowns, delivery claims, trigger explanations and reversible per-History-entry clipboard inclusion.
- Portable GitHub repository workflow skill and guarded-file-tool reminder examples.
- Synchronized extension Help, infrastructure documentation, root README, CLI reference, Guide Prompt and SystemPrompt.

### Verified automated checkpoints

Complete repository regression at commit 3705732f5af4921c1301771a25ae4c681f32ed31:

- Windows: 2,555 tests, 2,492 passed, 63 skipped, zero failures.
- WSL Linux: 2,555 tests, 2,443 passed, 112 skipped, zero failures.
- Electron workspace: 120 scenarios passed on both platforms.

Extension regression at the same checkpoint:

- Windows: 517 tests, 512 passed, five skipped, zero failures.
- WSL Linux: 517 tests, 515 passed, two skipped, zero failures.

Subsequent documentation and test-only checkpoints:

- 0c6c7e8: Updated public documentation and corrected missing isolated workspace IPC handlers. All 120 workspace scenarios passed on both platforms with no missing-handler warnings.
- 9bb9b30: Added deterministic late-Stop renderer acceptance. All 121 workspace scenarios and all eleven focused reminder delivery and policy integration tests passed on Windows and WSL Linux. Successful, failed, cancelled and already-published completion outcomes were covered.

The complete repository regression predates these two documentation and test-only commits. Their affected suites were rerun successfully; the full repository suite was not repeated after them.

### Native Windows acceptance

The practical extension workflow was exercised in the running desktop application on 2026-12-11, using CopyTerminal 1.0.1 and PowerShell 7.6.11:

- Installed both distributed examples without replacing an existing installation. All nine expected files matched the repository source.
- Discovered the GitHub workflow skill and its associated tool without restarting the application.
- Retrieved LOD2, LOD1 and LOD0 through the actual Agent interface.
- Validated the associated tool while confirming that validation alone did not expose an executable invocation.
- Generated the untrusted-tool security Review, including canonical installation identity, fingerprint and complete three-file inventory.
- Inspected the actual associated implementation, explicitly approved it and executed it through the ordinary Agent registry.
- Confirmed the reported branch and commit against independent built-in Git queries.
- Modified the installed Help document and observed revocation of executable availability.
- Restored the original reviewed bytes. Verified all three file hashes while the tool remained absent from executable Help.
- Explicitly reapproved the restored bundle and successfully executed it again without restarting.
- Generated an ordinary improvement Review for the enabled fingerprint.
- Manually previewed and attached LOD1 to a completed execution. Returned the separate attached-skill-context JSON with matching document hash and associated-tool discovery metadata.
- Deliberately executed a simple native PowerShell file write and received the installed contextual reminder in a separate JSON attachment after the completed execution transcript.
- Verified the reminder's identity, triggering invocation, guidance hash, suggested tools and unchanged successful execution outcome.
- Removed the disposable acceptance file using its verified SHA-256 and line-count guard.

The practical GitHub example performs bounded local read-only Git queries. Neither approval nor successful execution establishes remote connectivity or authorization to publish changes.

### Remaining limitations and follow-up checks

- Full native Linux desktop acceptance remains pending. WSL and Electron fixture results do not establish native desktop integration.
- Manual Windows interaction with reminder suppression and reinclusion has not been independently confirmed. Reversible selection, historical isolation and exact clipboard behavior passed automated Electron acceptance on both platforms.
- Native reminder cooldown persistence, live guidance replacement, multi-instance policy coordination and cancellation have automated coverage; an exhaustive manual desktop exercise was not performed.
- The initial native-file-tool detector deliberately recognizes a narrow subset of literal PowerShell and Bash file modifications. Additional candidate detectors remain optional future work.
- Reminder evaluation is cooperatively bounded, not a hard real-time guarantee. Guidance remains advisory and may be incorrect or untrusted.
- Executable tool isolation and bundle fingerprints are not a security sandbox. External dependencies and resources outside the bundle are not fingerprinted. Detached descendants and abrupt process termination have documented cleanup limitations.
- The GitHub example inherits the process environment and resolves Git through PATH. External Git behavior was not independently audited. Repository-selection environment sanitization and an aggregate query deadline are possible future improvements.
- Extension discovery is request-driven rather than dependent on a background filesystem watcher.
- The SystemPrompt contains 7,971 of its allowed 8,000 LF-normalized characters. Future protocol additions should compact existing instructions where necessary.
- Native execution output may be copied before settlement; such a copy is incomplete and does not establish final reminder availability. Copy the completed History entry for final acceptance evidence.

The extension implementation is complete. Remaining manual platform checks are explicitly deferred rather than reported as passed. Development can proceed to Task 26 without expanding the initial extension feature scope.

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

- [x] Define shared metadata and discovery contracts.
- [x] Define persistent extension-root configuration.
- [x] Define extension identities and collision handling.
- [x] Define extension trust and activation policies in 24C.
- [x] Verify recursive discovery and extension boundaries.
- [x] Verify on-demand catalog refresh without restart.
- [x] Verify multi-instance configuration behavior in targeted tests.
- [x] Verify incomplete and malformed extension handling.
- [x] Implement extension-root management IPC and Menu controls.
- [x] Verify Windows manual extension Menu acceptance.
- [x] Verify Windows and WSL Linux targeted filesystem and extension regression.
- [ ] Verify execution-time registry refresh and active-run consistency during 24B and 24C.
- [ ] Verify native Linux desktop acceptance during final integration.

### Implementation checkpoint - 2026-12-05

Implemented and verified:

- 24A.1: Persistent independent extension-root configuration.
- 24A.2: Recursive discovery and extension boundaries.
- 24A.3: Common manifest and metadata validation.
- 24A.4: Catalog construction, identity conflicts and verified file reading.
- 24A.5: Management service, native directory selection and IPC.
- 24A.6: Extension Menu, folder creation, reset and explicit refresh.
- 24A.7: Eight Windows manual Menu acceptance checks.
- 24A.8: Targeted Windows and WSL Linux automated verification.

Both platforms passed all 101 extension tests and all 96 existing workspace browser scenarios.

The Menu refreshes on opening, after location changes and through an explicit Refresh button. Continuous background scanning is not currently required. Automatic refresh at relevant execution and authoring boundaries will be integrated with the dynamic registry.

The shared foundation is ready for 24B. Execution-specific lifecycle checks remain outstanding and must be completed alongside 24B, 24C and final integration.

Executable tools are not currently activated or executed. No trust fingerprint or Review action has been implemented.

Native Linux desktop acceptance and complete repository regression remain pending. The implementation is uncommitted.

## 24B - Dynamic tools

### Implementation sequence

- [x] 24B.1 - Declarative tool definition and validation (Windows and WSL Linux verified).
- [x] 24B.2 - Initial non-interactive implementation runtime and execution contract (Windows and WSL Linux verified; production integration and trust checks pending).
- [ ] 24B.3 - Dynamic registry and parser integration (registry snapshots, schema-aware parsing and execution adapters implemented; production registration and active-run consistency pending). Windows passed 538 selected regression tests; WSL Linux passed 537 with one skip and no failures.
- [ ] 24B.4 - Guarded tool creation and editing (management service, production command, Help, Tools/Grid editor and Windows/WSL regressions implemented; native Windows listing and Help verified; complete user-authorized authoring and activation workflow remains to be accepted).
- [ ] 24B.5 - Dynamic Help and schema-driven editors (documentation snapshots, schema propagation, generic Tools/Grid rendering, dynamic Help choices, schema-aware diagnostics and generic highlighting verified through selected Windows/WSL Linux regressions; unified internal Agent service implemented; production authorization integration pending).
- [ ] 24B.6 - Execution, cancellation and History integration (unified internal Agent service, real worker execution, output budgets, execution monitoring, Stop, Skip, section deadlines, cancellation during authorization, shared execution lock, retained schema navigation and actual History restoration with unavailable-tool rejection verified through selected Windows/WSL Linux regressions; production fingerprint and version binding pending).
- [ ] 24B.7 - Regression and integration testing (accumulated component regression and 109 Electron workspace scenarios passed on Windows and WSL Linux; complete production activation regression and native Linux desktop acceptance remain pending).

Reuse the shared extension infrastructure and existing Agent execution mechanisms.

Implement the dynamic tool runtime independently of the trust interface where useful for testing. Production activation must remain disabled until the explicit user approval and fingerprint requirements in 24C are satisfied.

Prefer a small, documented initial implementation contract over speculative support for every possible runtime or tool interface.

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

## 24C - Tool review, trust and activation

### Implementation sequence

- [x] 24C.1 - Deterministic whole-bundle SHA-256 fingerprinting, bounded verified content reads, complete inventory, mutation detection and cancellation (Windows and WSL Linux component regression verified).
- [x] 24C.2 - Persistent trust records, explicit approval, revocation and observed-change invalidation (backend component regression verified on Windows and WSL Linux).
  - [x] 24C.2a - Application-owned versioned trust store, explicit revision-guarded transitions, fingerprint clearing, persistent revoked states and configuration locking (Windows and WSL Linux component regression verified).
  - [x] 24C.2b - Discovery-bound trust evaluation, fresh approval observations, mismatch invalidation, review binding and per-invocation verification.
- [x] 24C.3 - Review inventory, line counts and context-sensitive review prompts for definition-ready tools (Windows and WSL Linux component regression verified; invalid-bundle repair Review remains a separate follow-up).
- [ ] 24C.4 - Menu trust presentation, Review action and explicit user enable/disable confirmation (backend and renderer verified, including 117 Electron workspace scenarios on Windows and WSL Linux; Review output presentation and native desktop confirmation/clipboard acceptance pending).
- [x] 24C.5 - Authorized registry publication and live parser, diagnostics, Help and execution integration (automated verification complete; native desktop acceptance remains in 24C.7).
  - [x] 24C.5a - Authorized Agent snapshot builder, fingerprint-bound retained Help, approval generation identity and per-invocation trust checks with real dynamic workers (Windows and WSL Linux component regression verified).
  - [x] 24C.5b - Live registry refresh, production parser/diagnostics and execution integration (single-use preparation tickets, persistent approval consistency and existing workspace regression verified).
  - [x] 24C.5c - Live activation and refresh invalidation (real registry, preload and staged worker acceptance in the isolated Electron harness on Windows and WSL Linux).
- [x] 24C.6 - Execution preparation and historical bundle-version binding (verified temporary execution copies, observed-source invalidation, historical version acknowledgement through Run, Stop and section-deadline cleanup; Windows and WSL Linux regression verified).
- [ ] 24C.7 - Complete repository regression verified with four concurrent test files: Windows 2,369 passed / 62 platform skips; WSL Linux 2,321 passed / 110 platform skips; 2,431 tests on both platforms, including 117 Electron workspace scenarios. All six process-test files affected by the earlier unrestricted-concurrency failures passed serially with their original assertions and deadlines. Native desktop acceptance remains pending.
- [x] 24C.8 - Review presentation and repair-oriented Review verified on Windows and WSL Linux, including exact clipboard copies, unchanged execution transcripts and History, directory-specific invalid candidate selection, incomplete inventory reporting and separation from approval capabilities. Native desktop acceptance remains in 24C.7.

Fingerprint version 1 includes all relative directory paths and all regular file paths, sizes and raw-content SHA-256 digests, with POSIX executable permission bits where applicable. Canonical encoding is deterministic and independent of traversal order and timestamps. Directory location is retained separately and must be bound to approval identity by the trust service.

Initial limits: 10,000 entries, 32 nested directory levels, 64 MiB per file and 128 MiB aggregate file contents. Unsupported names, symbolic links, special filesystem objects, unreadable content and incomplete observations fail closed.

The fingerprint is a bounded filesystem observation, not an atomic snapshot, a security certification or a sandbox. No production authorization or activation is introduced by this component.

### Goal

Make it straightforward to inspect, review, improve and explicitly trust discovered dynamic tools.

Discovery must never imply trust. A newly discovered tool is disabled and untrusted until the user explicitly enables it.

The review workflow should support both initial security audits and ordinary iterative improvements. It must not be limited to security reviews.

### Menu and tool management

Provide a menu listing all discovered dynamic tool candidates.

Each tool entry should display:

- Tool name and declared identity.
- Its current source location.
- Its discovery, validation and trust status.
- Whether it is enabled or disabled.
- Relevant diagnostics when it cannot be enabled.

Each tool has:

- An enable/disable toggle.
- A Review button.

New tools are disabled by default.

Invalid, conflicting, reserved or otherwise unavailable tools must not become executable through the toggle.

The user must be able to enable and disable individual tools without restarting CopyTerminal. Changes become effective for subsequent Agent executions.

The menu must distinguish between:

- Discovered but untrusted.
- Trusted and enabled.
- Disabled by the user.
- Automatically disabled because its source changed.
- Invalid, conflicting or unavailable.

### Review prompt generation

The Review button must generate a structured, copyable review prompt in the CopyTerminal output.

Current implementation copies the prompt directly to the clipboard without replacing execution output or History. The output-panel presentation remains an open requirement, and Review for definition-invalid bundles is not implemented.

It does not execute the tool, run an audit itself or automatically enable anything.

The generated prompt must identify the exact tool being reviewed and provide enough information to inspect its complete source.

Include:

- Canonical configured extension root.
- Absolute tool directory.
- Declared tool identity and manifest information.
- A deterministic directory tree.
- Every file's relative path.
- A line count for every file where line counting is supported.
- An explicit indication when a file cannot be counted or inspected.
- Relevant discovery and validation diagnostics.

The inventory should include implementation files, Help, manifests, tests and dependency definitions where present.

Do not silently omit files from the inventory.

The prompt should request a review of the complete tool, considering:

- Correctness and reliability.
- Maintainability and architecture.
- API and argument design.
- Usability and documentation.
- Platform compatibility.
- Dependencies and external assumptions.
- Testing and failure handling.
- Security and permission implications where relevant.

If the actual source contents are not included, the review must request the necessary source files before making claims about their implementation. An inventory alone is not a completed source review.

Use the same line-count semantics as the general tree enhancement in Task 26. Reuse shared counting infrastructure where practical.

### Context-sensitive review type

The generated review prompt depends on the tool's current trust state.

**Untrusted tool:**

- Request an explicit security audit of the implementation.
- Inspect what the tool can access, execute, modify or transmit.
- Examine dependencies and potentially destructive operations.
- Identify unexpected permissions, hidden behavior and unsafe assumptions.
- Also review the general design and suggest improvements.

This is the review workflow before the user decides to trust a tool for the first time.

**Trusted tool with a matching fingerprint:**

- Request an ordinary code review and improvement assessment.
- Focus on correctness, architecture, maintainability, usability, documentation and possible enhancements.
- Do not require repeating the initial security approval process merely because the user requested another review.

Generating a review prompt never grants trust or creates an approval. Refreshing the current integrity state during Review may independently detect a modification and invalidate an existing approval.

### Trust and fingerprint lifecycle

Use a SHA-256 content fingerprint to associate explicit user approval with an exact tool implementation and canonical installation location.

The fingerprint covers the complete tool directory contents, using a deterministic representation of relative paths and raw file contents.

Include the manifest, Help, implementation files, tests and other files belonging to the tool. Added, removed, renamed or modified files change the fingerprint.

Store trust records in application-owned configuration, not inside the tool directory. A tool must not be able to declare itself trusted.

The lifecycle is:

1. A newly discovered tool has no approved fingerprint and is disabled.
2. The user may optionally press Review to generate a security-audit and improvement prompt.
3. The user decides whether the implementation is acceptable. An external LLM review is helpful but not mandatory.
4. The user explicitly enables the tool and confirms acceptance of its current implementation and ordinary user-level permissions.
5. CopyTerminal verifies the same bundle before and after confirmation, then records its fingerprint, canonical installation identity and unique approval revision.
6. Subsequent executions are permitted only while the current installation, fingerprint and approval revision match the selected execution snapshot.

If a Review observation exists for the selected tool, a changed version must not silently replace it during approval. Refresh Review before enabling that changed version.

CopyTerminal cannot independently verify that an external LLM review was completed. Enabling is an explicit user decision, not an automatic consequence of generating or receiving a review prompt.

**Fingerprint invalidation:**

- An observed addition, removal, rename or modification invalidates the existing approval.
- A tool whose fingerprint or installation identity no longer matches must be disabled for subsequent executions.
- The stale fingerprint must be cleared, and restoring original bytes must not restore revoked approval.
- Its next Review action requests a new security audit.
- The user must explicitly approve the current version again. Performing Review remains optional.
- An enabled installation that cannot be established as unique, valid and readable is conservatively invalidated. Cancellation alone is not evidence of a change.
- If persistent invalidation fails, execution remains blocked. The current trust service retains a pending invalidation and retries it before subsequent trust decisions.

**Manual disable:**

- Explicitly disabling a tool clears its fingerprint.
- Enabling it again requires new explicit approval. Review is available but not mandatory.
- Every approval or revocation has its own revision, preventing outdated observations from overwriting newer decisions.

**Reviewing trusted tools:**

- Reviewing an unchanged trusted tool generates a general improvement review.
- Prompt generation does not change its enabled state or fingerprint.
- If a modification is detected, the independent integrity invalidation policy applies.

Verify the current fingerprint before execution. A modified implementation or newer approval revision must never silently replace the version selected for an invocation.

Implemented: the authorized registry retains fingerprint-bound Help and approval revisions; Run consumes a single-use source/frame-bound preparation ticket. Each dynamic invocation verifies source trust, stages a complete fingerprint-matching temporary bundle and rechecks authorization before launch. The worker resolves bundled dependencies from the copy and uses the selected project cwd. Stop, timeout and normal settlement release the copy. External dependencies and abrupt-termination cleanup remain outside the guarantee. Historical version changes require explicit acknowledgement.

Keep active executions consistent with the immutable execution snapshot requirements in 24A.

### Important limitations

A matching fingerprint means that the user previously approved the same tool contents. It does not prove that the implementation is safe.

Fingerprinting is an integrity and trust-tracking mechanism, not a security sandbox.

Process isolation, execution limits and filesystem permissions remain separate responsibilities.

The LLM must not be able to approve its own generated tools or bypass the explicit user trust decision.

### Acceptance

- [ ] Show all discovered tool candidates in the menu.
- [ ] Display validation, availability and trust status.
- [ ] Implement individual enable/disable toggles.
- [ ] Keep newly discovered tools disabled by default.
- [ ] Generate review prompts containing exact source paths and file inventories.
- [ ] Include directory trees and per-file line counts.
- [ ] Generate security-audit prompts for untrusted tools.
- [ ] Generate general improvement prompts for unchanged trusted tools.
- [ ] Require explicit user confirmation before initial activation.
- [ ] Implement deterministic SHA-256 fingerprints.
- [ ] Store trust records outside extension directories.
- [ ] Invalidate trust when any tool file changes.
- [ ] Automatically disable modified tools.
- [ ] Clear fingerprints when tools are manually disabled.
- [ ] Require fresh explicit approval after trust invalidation or manual disable; offer an optional security Review of the current implementation.
- [ ] Verify that Review never changes trust or activation state.
- [ ] Verify that tools cannot approve themselves.
- [ ] Verify that active executions remain consistent during source changes.
- [ ] Test file additions, removals, renames and modifications.
- [ ] Test duplicate identities and invalid tools.
- [ ] Verify that fingerprints and activation behave consistently on Windows and Linux.

## 24D - Skills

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

- [x] Define skill metadata and directory boundaries for prompt documents (associated tool boundaries remain pending).
- [x] Implement LOD2, LOD1 and LOD0 retrieval.
- [x] Implement compact skill listings.
- [x] Implement skill search.
- [x] Implement manual skill attachment to completed History entries.
- [x] Integrate context attachments with copied output and History.
- [x] Implement LLM-driven skill retrieval operations, including parser diagnostics and Tools/Grid editing.
- [ ] Support skills containing dynamic tools.
- [x] Verify live skill refresh without restart through automated service and Electron acceptance.
- [x] Verify bounded context consumption using document, pagination, attachment-count and byte limits.
- [x] Verify explicit skill reloading and retained historical document versions.
- [ ] Add a practical combined skill-and-tool example.
- [ ] Native desktop Skills acceptance and evaluation of standalone manual context copying without a completed History entry.

Automated 24D.2b checkpoint: Windows 427 extension tests passed with 5 platform-specific skips; WSL Linux all 432 passed. All 120 Electron workspace scenarios and 18 Git tracking tests passed on both platforms. Attachments retain exact document content and hashes separately from immutable Raw and Processed transcripts. Native desktop acceptance is still pending.

## 24E - Contextual reminders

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

## 24F - Final integration

### End-to-end workflow

Demonstrate the complete extension lifecycle:

1. The LLM discovers a specialized skill and retrieves its relevant instructions.
2. It discovers an associated dynamic tool.
3. The user requests a review of the newly discovered tool.
4. CopyTerminal generates a review prompt containing the source location, directory tree and file inventory.
5. The user shares the prompt and source with the LLM for a security and quality review.
6. The user iterates on the implementation until satisfied.
7. The user explicitly enables the tool, creating its trust fingerprint.
8. The LLM uses the tool in subsequent Agent executions without restarting CopyTerminal.
9. A source modification invalidates the fingerprint and disables the tool until it is reviewed and approved again.
10. The user can review an unchanged trusted tool again for ordinary improvements.
11. A later inefficient operation triggers an appropriate contextual reminder.
12. The reminder encourages use of the existing capability.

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
- Whether approval follows a tool moved between configured roots when its identity and content fingerprint remain identical.
- How external dependencies and runtime-installed packages are represented in tool review and trust records.
- Generic schema-driven tool rendering versus specialized rendering extensions.
- Whether skills can be grouped, nested or depend on other skills.
- How manual context attachments appear in copied output and History.
- Reminder detector language and declarative rule format.
- Scheduling of detection before, during or after execution.
- Reminder cooldowns, priorities and output budgets.
- How to expose associated skills when a dynamic tool is discovered.

Resolve these decisions incrementally during the corresponding implementation phases.

Do not implement speculative features solely because they appear in this planning document.