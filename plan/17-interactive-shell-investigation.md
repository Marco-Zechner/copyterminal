# 17 - Interactive shell feasibility investigation

Status: Complete

Type: Research and design.

Source: raw.txt interactive shell appendix.

Dependencies: None for investigation; coordinate with task 16 before implementation.

## Objective

Determine whether genuine interactive terminal sessions should be added to CopyTerminal.

Do not implement a production interactive shell as part of this investigation.

## Investigate

- Current non-interactive PowerShell process architecture.
- Why redirected stdin/stdout is insufficient for some interactive programs.
- Windows ConPTY and PTY-based approaches.
- Potential node-pty and terminal-renderer integration.
- Electron native module packaging requirements.
- Persistent PowerShell session state.
- Interactive prompts and user input.
- ANSI sequences and terminal cursor control.
- Terminal resizing.
- Process cancellation and cleanup.
- Multiple simultaneous sessions.
- Separation from normal Agent execution.

## Compare approaches

1. Open an external terminal for interactive commands.
2. Open a dedicated interactive popup window.
3. Integrate a terminal emulator into the main workspace.
4. Keep CopyTerminal non-interactive.

Evaluate complexity, reliability, usability and dependency costs.

## Deliverable

Write a design recommendation in plan/interactive-shell-design.md.

Include:

- Recommended approach.
- Reasons for rejecting alternatives.
- Required dependencies.
- Proposed UI.
- Process lifecycle.
- Risks and limitations.
- Smallest useful prototype.
- Proposed follow-up implementation tasks.

## Acceptance criteria

- Distinguish interactive terminals from ordinary streamed command execution.
- Identify an achievable Windows-compatible architecture.
- Explain how interactive sessions coexist with Agent mode.
- Do not introduce production dependencies without approval.

## Verification and commit

Review the design recommendation.

Commit the design document separately.

## Investigation outcome

The user clarified that interaction must attach to an already running Shell or Agent operation, rather than launching a separate persistent terminal.

The accepted recommendation is to:

- Modernize the PowerShell runtime first.
- Prototype bidirectional communication through existing process streams.
- Introduce an optional popup attached to the original execution.
- Provide explicit, manual and conservative automatic interaction triggers.
- Preserve execution identity, continuation policies and process lifecycle.
- Investigate ConPTY only if ordinary redirected streams prove insufficient.

See interactive-shell-design.md for the complete recommendation, alternatives, risks and prototype acceptance criteria.

The environment investigation confirmed Windows PowerShell 5.1 and did not detect PowerShell 7.

No production dependencies or runtime changes were introduced.

Follow-up tasks 17A through 17F precede final integration task 18.

Suggested commit: Document interactive shell architecture options