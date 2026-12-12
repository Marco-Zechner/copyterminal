# Task 28 - Default Skills and contextual reminders

Status: In progress.
Recorded: 2026-12-12.

## Motivation

CopyTerminal should provide useful reusable guidance immediately after installation. Users should not need to discover and manually install every fundamental extension.

The initial collection should focus on CopyTerminal-specific workflows rather than generic programming instructions.

## Initial collection

- tool-creation: A practical procedure for designing, creating, implementing, validating, testing and reviewing dynamic tools.
- extension-authoring: A procedure for creating Skills and declarative reminders.
- prefer-guarded-file-tools: Reuse the existing maintained reminder example.
- recover-before-retrying: Proposed reminder for failed batches with potentially retained modifications, requiring an application-owned detector.

Additional collaboration Skills and reminders may be introduced when their usefulness and triggering behavior are established.

The existing GitHub workflow example remains opt-in initially. Automatically installing a Skill containing executable tools could conflict with existing approved tool identities.

## Provisioning requirements

- Ship a curated collection of ordinary extension bundles with the application.
- Provision defaults into application-managed default extension roots.
- Do not automatically write into arbitrary custom extension locations.
- Do not overwrite, merge with or delete an existing user bundle.
- Detect existing identities, including extensions installed in organizational subdirectories.
- Preserve existing valid, invalid and partially authored user bundles.
- Do not automatically reinstall a previously provisioned extension that the user removed.
- Make newly introduced defaults available to existing installations without replacing earlier installed versions.
- Persist provisioning decisions independently of executable approval and reminder policy.
- Coordinate concurrent application instances using the existing configuration locking infrastructure where practical.
- Provide an explicit, non-destructive restoration action in the Extensions Menu.
- Never grant filesystem-root authorization or executable approval through provisioning.
- Preserve global and individual reminder enable settings.
- Keep failures isolated from ordinary application startup and existing extension discovery.

The exact provisioning state schema, publication strategy and retry behavior will be determined after inspecting the configuration lock and existing filesystem publication contracts.

## Resource ownership

Shipped resource files are application-controlled templates. Installed bundles are user-controlled copies.

The application must not load shipped and installed versions simultaneously as competing catalog entries.

Automatic updates must not overwrite user changes. Explicit restoration installs only missing defaults and must not silently replace modified bundles.

Reuse the existing guarded-file reminder source rather than maintaining a second divergent copy.

## Skill content

Use the existing LOD2, LOD1 and LOD0 contracts.

LOD2 identifies relevant requests and discovery keywords. LOD1 provides the practical workflow. LOD0 includes worked examples, detailed constraints and recovery instructions.

Authoritative Help remains the source of exact tool contracts. Skills must not grant authority, bypass root controls or duplicate obsolete invocation syntax.

## Reminder behavior

Retain application-owned deterministic detectors and bounded advisory evaluation.

New reminders must have concrete triggering evidence, reasonable cooldowns and specific corrective guidance. Do not infer mistakes merely from the presence of a native script or a long execution.

Existing Raw and Processed transcripts, History snapshots and execution outcomes must remain unchanged.

## Implementation stages

- [ ] 28A - Provisioning state, collision handling and startup integration.
- [x] 28B - Shipped Tool Creation and Extension Authoring Skills (e3f57ef; 27 passing focused tests and one platform-specific skip).
- [ ] 28C - Review additional useful collaboration Skills.
- [ ] 28D - Default reminders and additional deterministic detectors.
- [ ] 28E - Restore defaults, documentation and integration acceptance.

The content work may proceed before provisioning integration because ordinary Skill bundles can be verified through existing discovery and retrieval services.

## Verification

Test new installations, existing installations, custom roots, nested identity collisions, removed defaults, modified defaults, failed and interrupted provisioning, concurrent instances and explicit restoration.

Verify the actual shipped Skill documents through the production Skill service, including search and all three LODs.

Verify new reminder detectors independently and through completed Agent runs. Preserve existing cooldown, History, suppression and cancellation semantics.

Run Windows and WSL Linux regressions and perform relevant native Windows acceptance before marking the implementation complete.

No automatic publication or executable approval is authorized.