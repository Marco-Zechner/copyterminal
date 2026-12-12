# Task 28 - Default Skills and contextual reminders

Status: Implementation complete. Windows acceptance and Windows/WSL automated regression passed. Native Fedora desktop acceptance remains pending.
Recorded: 2026-12-12.

## Motivation

CopyTerminal should provide useful reusable guidance immediately after installation. Users should not need to discover and manually install every fundamental extension.

The initial collection focuses on CopyTerminal-specific workflows rather than generic programming instructions.

## Shipped collection

- tool-creation: A practical procedure for designing, creating, implementing, validating, testing and reviewing dynamic tools.
- extension-authoring: A procedure for creating Skills and declarative reminders.
- prefer-guarded-file-tools: Reuses the existing maintained reminder example and native-file-tool detector.
- recover-before-retrying: Advisory recovery guidance using the partial-batch-failure detector.

The existing GitHub workflow example remains opt-in. Automatically installing a Skill containing executable tools could conflict with existing approved tool identities.

Additional default extensions are deferred until concrete recurring workflows justify them.

## Provisioning behavior

- Ship a curated collection of ordinary extension bundles with the application.
- Provision defaults into application-managed default extension roots.
- Do not automatically write into arbitrary custom extension locations.
- Do not overwrite, merge with or delete an existing user bundle.
- Detect existing identities, including extensions installed in organizational subdirectories.
- Preserve existing valid, invalid and partially authored user bundles.
- Do not automatically reinstall a previously considered extension that the user removed.
- Make newly introduced defaults available to existing installations without replacing earlier installed versions.
- Persist provisioning decisions independently of executable approval and reminder policy.
- Coordinate concurrent application instances using configuration locks.
- Provide explicit, non-destructive restoration through the Extensions Menu.
- Never grant filesystem-root authorization or executable approval through provisioning.
- Preserve global and individual reminder enable settings.
- Isolate provisioning failures from ordinary application startup and existing extension discovery.

The version 1 default-extensions.json file records considered identities independently of their installed contents. The provisioner holds the provisioning-state and extension-settings locks throughout asynchronous discovery and publication.

Existing identities and occupied destinations are recorded without replacement. Custom roots are skipped without recording their defaults. Ambiguous invalid bundles can defer missing defaults rather than introduce identity conflicts.

Installation records are saved before publishing a new bundle. Interrupted publication can retain a partial directory. Neither startup nor explicit restoration automatically repairs occupied destinations.

Configuration locks coordinate cooperating application instances. They do not provide an atomic transaction against arbitrary same-user filesystem changes.

## Resource ownership

Shipped resource files are application-controlled templates. Installed bundles are user-controlled copies.

Only installed copies participate in ordinary extension discovery. Automatic updates do not overwrite user changes.

Restore defaults installs missing bundles at the selected application-managed default location. It does not populate custom roots, overwrite modified bundles, change reminder policy or approve executable tools.

The guarded-file reminder uses its existing example source rather than a duplicated resource.

## Skill content

The shipped Skills follow the existing LOD2, LOD1 and LOD0 contracts.

LOD2 identifies relevant requests and discovery keywords. LOD1 provides the practical workflow. LOD0 includes worked examples, detailed constraints and recovery instructions.

Authoritative Help remains the source of exact tool contracts. Skills do not grant authority or bypass root controls.

Tests verify complete guide sections, exact retrieval at every LOD, literal search, editable installed copies and the Tool Creation Skill's worked manifest and implementation.

## Reminder behavior

The native-file-tool detector retains its existing narrow PowerShell and Bash file-operation detection.

The partial-batch-failure detector observes a successful non-dry-run built-in write, replace, overwrite-lines, patch or delete invocation preceding a failed invocation. It does not prove that files changed, infer arbitrary native-script effects or recommend automatic rollback.

The shipped recovery reminder has priority 80 and a cooldown of two intervening completed Agent runs.

Both detectors use the existing bounded evaluation, priority ordering, policy, cooldown and contextual attachment infrastructure. Observations remain advisory and separate from original execution output and History.

## Implementation stages

- [x] 28A - Provisioning state, collision handling and startup integration.
- [x] 28B - Shipped Tool Creation and Extension Authoring Skills.
- [x] 28C - Review additional useful collaboration Skills; retain the focused initial collection and defer further additions.
- [x] 28D - Default reminders and additional deterministic recovery detector.
- [x] 28E - Restore defaults, documentation and integration acceptance.
- [x] 28F - Complete Windows and WSL regression, native Windows startup and recovery reminder acceptance.
- [ ] Native Fedora desktop acceptance, coordinated with the existing consolidated platform checklist.

## Implementation checkpoints

- e3f57ef - Add shipped tool creation and extension authoring Skills.
- c53f3be - Provision shipped Skills and reminders without overwriting user extensions.
- ad2122b - Add authorized restoration of missing default extensions.
- d5c3654 - Expose non-destructive default extension restoration in Menu.
- 8a8f587 - Add advisory recovery reminder for partially successful Agent batches.
- 5829c8b - Complete default extension collection and collaboration guidance.

## Automated verification

The final implementation checkpoint is 5829c8b71ef7fe013d7fa64718dc9590c435cbc6.

The final focused default extension and reminder integration suite passed 112 tests without failures or skips. The Help and Guide Prompt contract suite passed 31 tests without failures or skips.

Complete repository regression results:

| Platform | Total | Passed | Skipped | Failed | Cancelled | Electron scenarios |
|---|---:|---:|---:|---:|---:|---:|
| Windows | 2613 | 2549 | 64 | 0 | 0 | 122/122 |
| WSL Linux | 2613 | 2501 | 112 | 0 | 0 | 122/122 |

Both Electron suites include actual default restoration through the preload bridge, authorized IPC handler and provisioning service.

The Linux suite used an isolated checkout and an existing Linux dependency installation. Its installed dependency inventory had zero missing or differing locked versions.

The Linux test process succeeded. A subsequent checkout cleanliness assertion returned exit 1 because the deliberately created node_modules dependency symlink was untracked. Read-only inspection confirmed this was the only untracked entry, with no tracked or staged changes and both whitespace checks passing. No regression rerun was required.

The updated SystemPrompt contains 7974 LF-normalized characters, within its 8000-character limit.

## Native Windows acceptance

The user restarted CopyTerminal on 2026-12-12 at 05:21:31 and confirmed the requested manual checklist, including default extension visibility, existing GitHub extension preservation and updated SystemPrompt installation.

The native Agent run beginning at 05:23:31 verified:

- The configured default extension locations.
- Complete Skill discovery with tool-creation, extension-authoring and the previously installed github-repository-workflow.
- Literal search for create dynamic tool returned only tool-creation.
- Both default Skills returned their LOD1 documents with the exact shipped SHA-256 values.
- The existing github-repository-info tool remained available in the running Agent registry.

A disposable recovery probe deliberately produced a partial Agent failure:

- Invocation 15 successfully created the probe.
- Invocation 16 verified its original 57-byte content and hash.
- Invocation 17 rejected a second write with overwrite=false.
- Invocation 18 was skipped by the error policy.
- Execution retained exit code 1, one structured failure and one skipped invocation.
- Copy appended a separate recover-before-retrying contextual reminder with detector partial-batch-failure, priority 80 and cooldownRuns 2.
- The trigger correctly identified invocation 15 and the later failure at invocation 17.
- The retrieved guidance contained exactly 1926 bytes with SHA-256 a785554606f6642bab3fafa7585da4b4653ef024b4cd317d72b0a18870246690, matching the shipped resource.
- Reminder diagnostics were empty and limited was false.

Native reminder delivery and copied contextual framing are verified. Explicit restoration, reminder selection and lifecycle edge cases were verified through automated production-service and Electron tests, not independently repeated in the user's live application data.

The disposable probe is removed using its observed content hash before the acceptance record is committed.

## Remaining platform acceptance

On native Fedora, verify automatic provisioning at default locations, preservation of existing extensions, Skill search and retrieval, explicit restoration and delivery of the recovery reminder after a disposable partial Agent failure.

Preserve installed user extensions and existing approvals. Perform deletion, customization and interrupted-installation experiments only in disposable application data.

The previous Fedora acceptance source archive predates Task 28 and must not be presented as the current implementation.

No release publication, version change, remote push or executable approval is part of this task.