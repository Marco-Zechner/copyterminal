# 15G - Wrong-mode input detection

Status: Complete

Dependencies: 07, 12.6, 12.7, 15D.

## Objective

Warn the user when Agent input appears to have been pasted into Shell mode.

## Requirements

- Analyze the complete effective Shell input across prefix, raw and suffix.
- Detect likely Agent input using recognizable protocol structure.
- Highlight the Agent mode button orange when likely Agent input is detected.
- Reevaluate detection after paste, typing, deletion and source restoration.
- Remove the warning when the input no longer resembles Agent input or Agent mode is selected.
- Recognize incomplete and invalidated Agent batches where sufficient protocol evidence exists.
- Reuse existing protocol detection infrastructure where appropriate.
- Avoid expensive parsing on every keystroke.
- Provide a tooltip explaining why the Agent button is highlighted.

## Safety and interaction

- Do not automatically switch modes.
- Do not automatically execute, transfer or modify input.
- Do not mistake isolated Agent keywords or ordinary PowerShell strings and comments for complete Agent batches.
- Keep the warning visually distinct from the selected mode state.

## Verification

- Paste a complete Agent batch into Shell mode.
- Paste an incomplete Agent batch into Shell mode.
- Verify detection across independent input fragments.
- Verify that ordinary PowerShell does not trigger the warning.
- Verify that clearing or replacing the input removes the warning.
- Verify that switching to Agent mode removes the warning.
- Add automated detection and Electron integration tests.

Suggested commit: Detect Agent input pasted into Shell mode

## Completed implementation

- Lightweight structural detection of likely Agent input in Shell mode.
- Complete effective source analysis across prefix, raw and suffix.
- Recognition of complete, incomplete, escaped and invalidated Agent batches.
- Conservative exclusion of PowerShell comments, quoted strings and here-strings.
- Debounced detection with a 180 ms interval.
- Cancellation of stale detection requests and immediate removal of obsolete warnings.
- Orange Agent mode button highlighting with an explanatory tooltip.
- Independent selected-mode and warning states.
- Integration with existing input refresh and source restoration behavior.
- No automatic execution, mode switching, source modification or source transfer.

## Intentional limitations

- Detection is advisory and does not disable Shell execution.
- PowerShell lexical context detection is not a complete PowerShell parser.
- Isolated Agent markers and single invocations without additional structural evidence do not trigger a warning.
- Explicit mode switching retains each mode's independently stored input.

## Verification

- 33 detector and controller tests passed.
- 61 parser, invalidation, Agent regression and fragment-state tests passed.
- 28 actual Electron workspace checks passed.
- Manual verification accepted by the user.
- Complete regression suite passed before committing.
- Existing Electron test-harness and Git line-ending warnings remain unchanged.