# 04 - Structured tool results and failure handling

Status: Completed

Source: raw.txt sections 5.5 and 11.

Dependencies: None.

## Objective

Ensure all tools expose consistent and reliable execution results.

## Existing implementation

Structured failures, nonzero process exit propagation and per-tool history were introduced in commit 00c5f2b.

Inspect those changes before implementing anything new.

## Implementation

Standardize results around:

- ok: boolean
- output: optional string
- error: optional error information
- exitCode: optional integer

Requirements:

- Audit every existing tool.
- Eliminate remaining ambiguous success/failure returns.
- Distinguish streamed output from returned output.
- Prevent duplicate output emission.
- Treat failed validations and nonzero child exits as failures.
- Do not infer failure by searching human-readable output for error strings.
- Do not classify ordinary native stderr warnings as failures.
- Preserve tool-start and tool-end history events.
- Preserve accurate execution statistics.
- Preserve cancellation and cleanup behavior.
- Define a common cancellation interface for future section deadlines.

## Acceptance criteria

- Every tool follows the result contract.
- Invalid arguments and missing files produce structured failures.
- Git warnings with exit code zero do not cause false failures.
- Nonzero Git and PowerShell exits propagate correctly.
- Tool history accurately reflects execution results.
- Output truncation will remain independent of execution success.

## Verification and commit

Extend the existing failure propagation tests.

Run all regression tests, review the diff and commit.

Suggested commit: Standardize agent tool result and cancellation contracts