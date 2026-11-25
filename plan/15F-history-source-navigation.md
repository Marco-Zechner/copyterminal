# 15F - History source navigation

Status: Pending

Source: User-requested navigation from history progress entries to input and output.

Dependencies: 12.6, 15A, 15B, 15E.

## Objective

Make execution-progress entries directly navigable to their corresponding input invocation and output result.

## Source mappings

- Retain exact input source ranges for execution-progress entries.
- Use stable invocation identities rather than matching command text.
- Distinguish repeated identical invocations.
- Map input ranges across prefix, raw and suffix.
- Preserve mappings for retained historical input snapshots.
- Handle directives, skipped tools, interrupted tools and failed tools.

## Output mappings

- Retain raw output ranges associated with each execution-progress entry.
- Retain separate processed output ranges.
- Account for compression, truncation and structural output metadata.
- Associate test summaries with their originating execution.
- Support partial or unavailable output ranges explicitly.
- If output content was omitted, navigate to its omission marker or nearest meaningful boundary.
- Do not invent offsets for nonexistent output.

## Navigation behavior

- Clicking a progress entry navigates to the corresponding input invocation.
- Navigate to the corresponding output in both Raw and Processed representations.
- Preserve the chosen output view and maintain its relevant navigation position.
- Scroll the relevant source ranges into view.
- Highlight the selected invocation and result.
- Position the native input caret appropriately where possible.
- Support corresponding rendered Tools and Grid modules.
- Expand collapsed regions when necessary.
- Do not trigger execution through navigation.
- Do not silently overwrite unsaved current input when navigating historical runs.
- Make history snapshot loading explicit when needed.
- Avoid unnecessarily stealing keyboard focus from the user.

## Shell runs

- Support meaningful Shell source/output associations where available.
- Do not claim per-command source mappings when the execution model cannot provide them.
- Document whole-script navigation fallback for unmapped Shell output.

## Acceptance criteria

- Clicking an Agent tool progress entry locates its exact invocation.
- Corresponding output can be located in both Raw and Processed views.
- Repeated commands are navigated independently.
- Compression and truncation do not produce incorrect offsets.
- Failed, skipped and interrupted entries behave predictably.
- History eviction removes associated mappings.
- Navigation does not modify or execute source.

## Verification and commit

Test invocation identity, input ranges, output ranges, repeated commands, compression, truncation and history eviction.

Manually verify navigation in Raw, Tools and Grid input modes.

Run regression tests, review the diff and commit.

Suggested commit: Link history progress entries to input and output ranges