# 17F - Conditional ConPTY feasibility investigation

Status: Complete - implementation deferred.

Dependencies: 17A, 17B, 17C, 17D, 17E.

## Objective

Determine whether the existing redirected-stream interactive execution architecture is insufficient for the practical requirements of CopyTerminal.

ConPTY implementation is conditional on establishing a concrete requirement that cannot reasonably be satisfied by the current architecture.

## Evidence

Tasks 17A through 17E implemented and verified:

- PowerShell 7.6 LTS execution.
- Bidirectional communication with original Shell and Agent processes.
- Partial prompts and repeated line-oriented input.
- Python calculator interaction.
- Actual pip confirmation prompts.
- Manual interaction with unrecognized prompts.
- Explicit EOF and non-interactive execution.
- Individual Agent tool termination and whole-run cancellation.
- Bounded section deadline suspension.
- Independent read-only interaction transcripts in History.
- Raw and Processed output ownership.
- Successful complete regression suite containing 1,282 tests.

All five manual History acceptance checks passed.

The original specification requests practical interactive commands through a popup. It does not establish a requirement for complete terminal emulation.

## Remaining limitations

Redirected streams do not provide genuine terminal semantics.

Programs requiring a TTY, full-screen terminal rendering, console-specific keyboard input or cursor control may not work correctly.

PowerShell host-specific prompts such as Read-Host are not guaranteed to work.

ConPTY must be selected when creating the original process. It cannot generally attach a pseudoterminal to an already running redirected-stream process.

## Alternatives

Retain the existing pipe-based architecture.

Alternatively, introduce a ConPTY transport with node-pty or an equivalent native integration, together with a terminal renderer.

The latter would require additional work for native module compatibility, Electron packaging, terminal resizing, flow control, input handling, process lifecycle, diagnostics, output ownership and cancellation.

It would also require evaluating whether terminal presentation can satisfy existing exact-output expectations.

## Decision

Retain the current redirected-stream implementation.

The conditional requirement for adding ConPTY has not been established by the completed practical acceptance tests.

No production dependencies, new transport or terminal emulator are introduced.

Reopen this investigation if a concrete important workflow requires genuine terminal semantics.

This decision does not establish that the current transport supports all interactive applications. No ConPTY prototype or native dependency feasibility test was performed.

## Verification

The architecture review batch completed successfully with all 13 operations on December 2, 2026.

The working tree remained unchanged apart from the existing unrelated untracked prompt-package ZIP.

The existing 17E regression and manual acceptance results remain applicable.

Proceed to Task 18.

Suggested commit: Document ConPTY deferral and extend development roadmap