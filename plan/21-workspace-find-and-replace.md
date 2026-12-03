# 21 - Workspace find and replace

Status: Completed and verified (2026-12-03).

Dependencies: 12.5, 12.6, 15B, 15D, 15F, 18, 20.

## Objective

Provide ordinary editor find-and-replace functionality so the user can quickly locate and manually correct source text without running an Agent batch or writing a Hotfix.

Reuse the shared workspace editors rather than introducing a separate editor implementation.

## Controls

Provide a compact find-and-replace panel.

Use familiar shortcuts where they do not conflict with existing application controls:

- Ctrl+F: find.
- Ctrl+H: find and replace.
- Enter and Shift+Enter: navigate matching occurrences.
- Ctrl+Enter: replace the current occurrence while a Find or replacement field is focused.
- Escape: close the panel and restore editor focus.

Provide:

- Find text.
- Replacement text.
- Previous and next match.
- Current match index and total match count.
- Replace current.
- Replace all.
- Case-sensitive matching.

Investigate whole-word and regular-expression matching as optional extensions.

Prefer reliable literal matching before adding more advanced behavior.

Invalid search expressions must produce useful diagnostics.

## Scope

Support Shell, Agent and Hotfix input documents.

Allow find-only operations on Raw and Processed execution output.

Support independent Find and Replace targets for editable output prefix and suffix fragments.

Consider find-only support for live and archived interaction transcripts.

Execution output and historical transcripts remain read-only.

Clearly identify the active search target.

Switching editors or modes must not accidentally replace text in another document.

Do not search or modify unrelated files on disk.

## Canonical source

Agent and Hotfix replacements operate on their canonical source documents.

For Agent mode, Raw, Tools and Grid views must remain synchronized.

When a matching source range is not directly visible in the selected representation, reveal the relevant source without applying unintended serialization.

Search highlights must not change actual document text.

Keep source offsets correct across line-ending normalization, Unicode characters, syntax highlighting and output display projections.

## Editing safeguards

Show the number of matching occurrences.

Replace current must modify the intended occurrence only.

Replace all must operate on the explicitly selected document or supported selection scope.

Handle overlapping matches, empty searches and replacement text safely.

Do not repeatedly match newly inserted replacement text within the same Replace all operation.

Avoid replacing text in locked documents during execution.

Preserve existing validation, diagnostics and invalidation behavior.

Integrate with undo and redo.

Prefer one undoable operation for Replace all.

## UI and performance

Keep the panel accessible when resizing workspace columns.

Avoid obscuring important editor or execution controls.

Integrate search highlights with existing syntax highlighting and selection behavior.

Bound work for very large documents.

Keep navigation responsive with many matches.

Define behavior while output is actively streaming.

Do not introduce a new editor dependency unless the existing implementation cannot reasonably support the feature.

## Verification

- Find and navigate multiple occurrences.
- Find text containing spaces, quotes, backslashes and Unicode.
- Case-sensitive and insensitive matching.
- Single replacement and Replace all.
- Empty replacement deletes matching text.
- Undo and redo.
- Correct canonical Agent source updates.
- Raw, Tools and Grid remain synchronized.
- Hotfix editor search and replacement.
- Output search remains read-only.
- Streaming output search remains responsive.
- Mode switching does not target the wrong document.
- Execution locks are respected.
- Responsive layout, shortcuts and focus restoration.
- Complete regression suite including Tasks 19 and 20.
- Final manual integration acceptance for all added features.

## Implementation outcome

Completed using the existing canonical editor, fragment-sharing, source-projection and undo infrastructure. No additional editor dependency or execution protocol was introduced.

### Delivered behavior

- Shared Find and Replace panel with explicit search targets, literal multiline matching, case sensitivity, circular navigation and occurrence counts.
- Shell, Agent and Hotfix input search with Entire input, Prefix only, Raw only and Suffix only scopes. Hotfix exposes only its supported scopes.
- Independent editable output prefix and suffix search and replacement targets.
- Read-only search of displayed Raw and Processed execution output.
- Case sensitivity changes preserve the selected occurrence when it survives. Otherwise, navigation selects the closest preceding surviving occurrence or the first remaining occurrence.
- Ctrl+Enter invokes guarded Replace current without repeating replacements through keyboard auto-repeat.
- Exact canonical replacement with preservation of unrelated physical line endings and single-editor undo/redo.
- Stale search rejection, execution and preparation locks, and editor undo-budget checks.
- Tools and Grid search uses effective canonical source. Explicit input navigation or replacement safely synchronizes to Raw without discarding unsynchronized edits.
- Output fragment replacement does not switch the input representation or modify execution output, stored History records or registered files.
- Shared fragments follow the existing Shell/Agent sharing settings. Hotfix remains independent.
- Independent search decorations coexist with syntax highlighting, diagnostics and History navigation.
- Coalesced input refreshes and output-render integration preserve an existing streaming occurrence and viewport where possible.
- Replacement confirmation survives unchanged scheduled refreshes.
- Responsive top toolbar retains execution controls, Find and input view selection.
- Normal bottom footer contains output counts, Copy, Copy file, Processed/Raw and Clear.
- Find dropdowns and control heights match the existing dark workspace styling.

### Defined limits and deferred extensions

- Literal matching only. Regular-expression and whole-word matching remain optional deferred extensions.
- Interaction transcript search is not implemented.
- Maximum searchable document length: 5,000,000 UTF-16 code units.
- Maximum query length: 4,096 UTF-16 code units.
- Maximum retained matches: 50,000. Incomplete searches explicitly report their limit and cannot perform Replace all.
- Exact character decorations are limited to documents of 250,000 code units and the first 1,000 matches plus the current match. Larger documents use current-match line decoration and exact native selection. Extremely long lines may have limited horizontal positioning.
- Replace all must remain within one independent editor. Select a region to perform isolated bulk replacement when matches occur in several regions.
- Replacements crossing independent input regions, changing implicit separators or merging physical line endings are rejected.
- The existing 2,000,000-character editor history retention budget constrains undoable replacement size.
- Newly inserted multiline text follows the target region's existing line-ending convention.
- Navigation from rendered input views and replacement may change the selected representation to Raw. Undo restores canonical text, not the previous presentation.
- Search does not access project files or execute commands.

### Verification

Final verification on 2026-12-03:

- Complete repository regression: 1,751 passed, zero failures, cancellations or skips.
- Dedicated Find and Replace unit tests: 102 passed.
- Workspace browser acceptance: 92 scenarios passed.
- Interaction browser acceptance: 46 scenarios passed, including responsive header, footer and Find controls.
- Responsive layout exercised at widths down to 400 pixels.
- Original manual acceptance: all 20 checks passed.
- Additional manual acceptance: all nine checks passed, including case navigation, Ctrl+Enter, output fragments and the redesigned half-screen layout.
- Git diff whitespace validation passed.

An initial complete regression run passed 1,750 of 1,751 tests. The real interactive PowerShell deadline-survival test failed at tests/interactive-deadline.test.js:337. The test was unchanged; three isolated reruns passed, followed by a successful complete regression rerun. The intermittent failure was not reproduced during follow-up verification, and its precise cause remains unconfirmed.

No Agent tool, Help or SystemPrompt change is required for this editor-only feature.

Suggested commit: Add shared workspace find and replace controls