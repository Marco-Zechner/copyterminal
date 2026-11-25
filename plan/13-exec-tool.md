# 13 - Lightweight PowerShell exec tool

Status: Complete

Verification: 471 regression tests passed, including 27 Electron integration checks and 13 Exec-specific tests. Manual execution verification passed with four successful commands.

Source: raw.txt section 9.

Dependencies: 04, 07, 08, 09.

## Objective

Support simple one-line PowerShell commands without fenced script payloads.

## Syntax

Example: ~~:exec Get-ChildItem -Force | Select-Object Name, Length

## Implementation

- Register exec as an actual tool.
- Parse everything after the invocation as raw PowerShell text.
- Do not interpret key=value expressions as tool arguments.
- Require exactly one physical command line.
- Reject missing commands.
- Do not require a code fence.
- Provide an editable one-line rendered tool module.
- Preserve original raw command formatting.
- Reuse the existing PowerShell process execution infrastructure.
- Use the same working directory as pwsh.
- Reuse cancellation and section timeout integration.
- Use the shared output processor.
- Propagate actual process exit codes.

Do not create an independent PowerShell execution implementation.

## Acceptance criteria

- Pipelines, quoted strings and PowerShell expressions work.
- Command text containing equals signs remains unchanged.
- Empty and multiline commands are rejected appropriately.
- Nonzero exit codes produce structured failures.
- Cancellation and timeouts behave like pwsh.
- Raw and rendered input remain synchronized.

## Verification and commit

Compare equivalent exec and pwsh invocations.

Test cancellation, failures and output streaming.

Run regression tests, review the diff and commit.

Suggested commit: Add lightweight single-line PowerShell exec tool