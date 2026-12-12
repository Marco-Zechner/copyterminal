# Example CopyTerminal reminders

The guarded-file reminder is both a distributable source example and a shipped default extension. CopyTerminal provisions missing defaults at the application-managed Reminders location without overwriting existing bundles. The manual installation instructions below remain useful for custom locations. Check whether the identity is already installed before copying it. Use Restore defaults in Menu to restore a missing shipped reminder at the default location.

## Prefer guarded file tools

The prefer-guarded-file-tools bundle contains a declarative extension.json manifest and reminder.md guidance document. It selects the application-owned native-file-tool detector.

No executable detector code, external dependencies, credentials or network access are required.

### Installation

1. Open Extensions in the CopyTerminal Menu.
2. Identify the configured Reminders directory.
3. Create that directory through the Menu if it is missing.
4. Copy the complete prefer-guarded-file-tools directory into the configured Reminders directory.
5. Do not overwrite an existing reminder with the same identity.
6. Refresh the Extensions Menu.

The installed reminder should be definition-valid. Ensure contextual reminders are globally enabled and this reminder is individually enabled.

Reminder settings are separate from dynamic executable tool approvals. No executable approval is necessary for this declarative reminder.

### Triggering behavior

Use a disposable, user-authorized project directory.

The following PowerShell script is an example of a simple native operation that the detector recognizes:

    Set-Content -LiteralPath 'reminder-probe.md' -Value 'Reminder acceptance example.'

The corresponding Bash example is:

    echo 'Reminder acceptance example.' > reminder-probe.md

Run the appropriate script using a normal Agent pwsh or bash invocation. These examples create or overwrite a file, so use a new disposable file and verify that it does not already exist.

The operation itself runs normally. A matching advisory reminder is evaluated after execution settlement.

The detector does not execute the script a second time. It does not recognize every possible native file modification.

Complex transformations, computed paths, multi-command scripts, and conventional generated output locations are deliberately excluded from the initial detector's narrow matching rules.

### View and copy

After a matching run:

1. Open Reminders beside Copy and Skills.
2. Inspect the recorded invocation, detection reason and retained guidance.
3. Copy the Raw or Processed output.
4. Verify that contextual reminders appear in a separately labelled JSON section after the original transcript.
5. Exclude the reminder in the viewer and copy again.
6. Verify that the reminder is absent while the original transcript remains unchanged.
7. Reinclude it and verify that the retained guidance is restored.

The viewer belongs to the selected History entry. Its selection does not change installed reminder files or future reminder policy.

### Cooldown and live refresh

The default cooldown is three intervening completed Agent runs.

Immediately repeating the triggering operation normally does not produce another attachment. Ordinary completed Agent runs also advance the cooldown counter.

After the cooldown has elapsed, a new matching operation can produce another reminder.

Editing the installed reminder.md document changes guidance for future eligible runs without restarting the application. Previously retained observations preserve their original guidance.

Global and individual enable settings are available in the Extensions Menu and persist across application restarts.

### Removal

Remove only the installed example directory you explicitly created, or disable its reminder in the Menu.

Refresh discovery. The repository's example source remains independent of the installed copy.

Previously recorded History context is not removed or recalculated.

## Limitations

This reminder identifies likely opportunities to use dedicated guarded file tools. It is not a security detector or enforcement mechanism.

A detected operation may be appropriate, and a missed operation is not evidence that a script is safe.

Reminders do not alter execution success, failure, authorization or project-root permissions.