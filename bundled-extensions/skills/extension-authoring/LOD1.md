# Extension authoring

Use this Skill when the user wants reusable procedural guidance or an advisory reminder.

For executable functionality, retrieve the tool-creation Skill instead.

## Choose the extension kind

A Skill is retrieved when its guidance is useful for the current task.

A reminder is advisory guidance delivered after an eligible completed Agent execution when an application-owned detector identifies a supported triggering observation.

A tool is executable functionality and requires separate explicit user approval.

Do not create an executable tool when reusable instructions are sufficient.

## Author a Skill

1. Retrieve current extensions Help and inspect the configured Skills root.
2. Choose a unique portable lowercase ID and inspect existing identities.
3. Obtain appropriate root authorization before using dedicated file tools.
4. Create an ordinary bundle containing extension.json, LOD2.md, LOD1.md and LOD0.md.
5. Keep LOD2 short and searchable. Include important literal terms describing when to retrieve the Skill.
6. Use LOD1 for a practical overview and routine workflow.
7. Use LOD0 for detailed procedures, examples, recovery and less common requirements.
8. Retrieve all three levels through the actual Skill service and verify their content.
9. Verify relevant search queries discover the intended Skill.

## Author a reminder

1. Inspect current Help for supported reminder detectors.
2. Choose a detector whose actual behavior supports the intended guidance.
3. Use a unique ID, reasonable priority and appropriate cooldown.
4. Create extension.json and reminder.md within an authorized location.
5. Explain the observed issue, a useful corrective action and legitimate exceptions.
6. Verify definition status and an actual eligible triggering execution.
7. Verify History, separate copied guidance and per-entry inclusion controls.

A reminder manifest cannot introduce an arbitrary executable detector. New detector behavior requires an application implementation change and regression tests.

Do not duplicate a detector's guidance unnecessarily across many reminders.

## Boundaries

Installed extensions remain user-controlled. Do not overwrite existing bundles, recreate intentionally removed bundles or modify approval settings.

Neither Skill retrieval nor reminder delivery grants permissions or changes an execution result.

Retrieve LOD0 for example bundles and further authoring guidance.