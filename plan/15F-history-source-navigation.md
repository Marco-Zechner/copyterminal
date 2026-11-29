# 15F - History source navigation

Status: Complete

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

## Completed implementation

- Shared execution identities between the Agent backend and History renderer.
- Exact parser source ranges with independent prefix, raw and suffix editor projections.
- Independent Raw and Processed output ownership ranges, including delayed output emitted after tool completion.
- Ownership preserved through compression, truncation and section-budget buffering.
- Clickable History sections, tools, nested headings and test summaries.
- Snapshot validation that prevents navigation from replacing unsaved input or selecting another execution's output.
- Raw editor selection, persistent range highlighting and scrolling.
- Tools and Grid navigation using existing rendered forms.
- Automatic expansion of collapsed input and output regions.
- Physical output coordinate conversion for CRLF normalization and hidden ANSI styling sequences.
- Output-view switching that preserves the selected execution invocation.
- Live navigation updates when buffered output arrives or execution finishes.
- Shell heading output ranges and whole-script input navigation.
- Explicit backend-generated navigation markers for omission footer entries and error-policy messages.
- Blue exact-range highlights and amber fallback highlights.
- Bounded argument previews in History tool labels.

## Intentional limitations

- Shell input navigation selects the entire script rather than claiming precise runtime command positions.
- Nested Agent PowerShell headings navigate to their containing invocation.
- Test summaries navigate to their originating tool or Shell execution, not independently inferred test-result ranges.
- Completely omitted output prefers its authoritative footer entry, then available section metadata or a labelled boundary.
- Skipped tools without retained policy output receive no fabricated result highlight.
- Skipped tools in subsequent unexecuted sections do not automatically navigate to an earlier section's policy message.
- Native selection covers the first contiguous interval; persistent line highlights can represent multiple intervals.
- Changing input presentation or editing source clears the previous navigation decoration.
- History remains limited to the five retained in-memory executions.

## Verification results

- 120 focused navigation, ownership and History tests passed.
- 68 output-processing and Agent regression tests passed.
- 27 actual Electron workspace checks passed.
- Earlier complete regression verification passed all 893 tests before the five usability-polish tests were added.
- Final complete regression suite executed successfully before completion of this task.
- Manual Agent verification confirmed exact and fallback highlight colors, nested navigation, omission footer destinations, Raw/Processed mapping, skipped-tool policy destinations and argument previews.
- Shell, Tools and Grid behavior also covered by automated tests.
- Existing Electron test-harness warnings and Git line-ending warnings remain unchanged.