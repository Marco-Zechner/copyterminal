# 21 - Workspace find and replace

Status: Pending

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

Allow find-only operations on Raw and Processed output.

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

Suggested commit: Add shared workspace find and replace controls