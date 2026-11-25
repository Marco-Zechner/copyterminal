# 15B - Grid-based tool rendering

Status: Pending

Dependencies: 07, 08, 12, 13, 14.

## Objective

Introduce a compact alternative rendering mode for parsed Agent modules.

Display the execution sequence as a responsive grid of small blocks rather than vertically stacked expandable forms.

## Input rendering modes

Support three input views:

- Raw: original Agent source.
- Tools: existing expandable module forms.
- Grid: compact module sequence with a shared editor below.

All views must operate on the same underlying input and parsed modules.

Do not create an independent execution representation for Grid mode.

## Grid layout

- Display each parsed module as a compact block.
- Display primarily the module type, such as read, write, replace, search or section.
- Include text modules and unknown content blocks.
- Preserve the exact source and execution order.
- Use consistent block dimensions.
- Automatically wrap blocks into additional rows.
- Connect consecutive blocks visually with directional arrows.
- Indicate sequence continuation between rows.
- Recalculate layout when the input panel is resized.
- Avoid shrinking individual blocks below a usable size.
- Keep labels readable without awkward wrapping.
- Allow vertical scrolling for large module sequences.

## Selection

- Clicking a block selects its corresponding module.
- Clearly highlight the selected block.
- Only one module is selected at a time.
- Support keyboard navigation between modules.
- Preserve selection when switching views where possible.
- Show the module's sequence position.
- Optionally provide argument summaries through tooltips.

## Shared module editor

Display the selected module's editable form at the bottom of the input panel.

- Keep the editor in a consistent location regardless of the selected block.
- Reuse existing tool and directive renderers.
- Do not duplicate argument validation or serialization logic.
- Display all arguments and payload fields supported by the selected module.
- Preserve edits when selecting another block.
- Avoid requiring a separate confirmation for each edit.
- Keep the editor visible when scrolling through the grid.
- Allow independent scrolling within large module editors.
- Investigate a resizable divider between the grid and editor.
- Handle empty input and missing selection gracefully.

## Source preservation

- Switching rendering modes must not modify unchanged input.
- Grid edits must update only the intended source ranges.
- Preserve boundary markers, formatting and literal payloads.
- Preserve edits when returning to Raw or Tools view.
- Preserve existing prefix and suffix behavior.
- Preserve expanded and collapsed tool states when preparing and starting execution.
- Preserve rendered editor scroll positions, selections and focus where practical.
- Avoid rebuilding unchanged rendered modules merely to prepare execution.
- Keep module identity and editing baselines synchronized after execution preparation.
- Extend semantic highlighting to rendered tool headers, directives, arguments, paths and boundary markers.
- Distinguish unknown content from executable modules.
- Reuse the existing shared payload highlighting and color palette.
- Evaluate contrast and color consistency across Raw, Tools and Grid views.
- Add regression coverage for running with multiple expanded tool editors.
- History loading must work with Grid mode.
- Execution must be identical in all rendering modes.

## Architecture

Reuse existing AgentUI module state and AgentSource serialization.

Separate module editing from module presentation where necessary.

Prefer a shared module form implementation rather than maintaining separate forms for Tools and Grid.

Render or attach the selected form efficiently for large inputs.

## Acceptance criteria

- All tools and directives have selectable grid blocks.
- Blocks preserve source order.
- Grid wraps correctly when the input panel is resized.
- Selecting a block displays its form at the bottom.
- Edits survive selection changes.
- Switching between all three views preserves unchanged source.
- Nested fences and multiline payloads remain editable.
- Large inputs remain responsive.
- Running input from Grid mode produces identical results to Raw and Tools.
- History loading correctly restores input.

## Verification and commit

Add regression tests for shared module state, selection and source serialization.

Manually verify responsive layout, scrolling, selection and editing.

Run the complete regression suite.

Suggested commit: Add compact grid rendering mode for Agent modules