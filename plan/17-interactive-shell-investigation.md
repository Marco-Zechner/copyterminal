# 17 - Interactive shell feasibility investigation

Status: Pending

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

Suggested commit: Document interactive shell architecture options