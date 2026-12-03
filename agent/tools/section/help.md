# section - Execution and output configuration directive

## Root guard exception

Failed verify-root and switch-root operations abort all remaining operations, regardless of the configured section error policy.

An interrupted root guard also prevents execution from continuing in later sections. Successful switches update the working directory for subsequent tools and remain in effect after the section ends.

A failed switch leaves the previously selected root unchanged. Earlier successful operations are not rolled back.

Allowed-roots is a read-only inspection tool and follows ordinary section error policies.

## Purpose

Group Agent operations and define shared execution and output settings.

Section is a processor directive, not an executable tool.

## Syntax

```text
~~:section title="Inspection" maxOutputChars=12000 maxLineLength=2000 truncateDirection=end timeout=30000 combineLines=true error=stop
~~:tree path="." depth=3
~~:git status --short
```

## Arguments and defaults

All arguments are optional.

| Argument | Default | Meaning |
|---|---|---|
| title | Empty | Section display title |
| maxOutputChars | Unlimited | Cumulative transformed output budget, non-negative safe integer |
| maxLineLength | Unlimited | Content line limit, positive safe integer |
| truncateDirection | end | end preserves the beginning; start preserves the end |
| timeout | Unlimited | Cumulative section deadline in milliseconds, positive safe integer |
| combineLines | false | Enable blank-line and common-prefix compression |
| error | stop | Failure handling policy |

Titles must be text. Invalid or unknown settings fail parsing before any tool executes.

Every new section resets unspecified settings to defaults. Operations before the first explicit section use an implicit default section.

## Error policies

- `stop`: Stop the entire run when a tool fails.
- `skip-section`: Skip remaining operations in this section, then resume at the next section.
- `continue-next-tool`: Continue with the next tool after a failure.

Thrown exceptions, structured tool failures, validation failures during execution and nonzero process exit codes count as failures.

Recovered failures can still produce a nonzero overall run exit code. Output truncation is not a tool failure.

Use error=stop for dependent edits, tests, staging and commits.

## Timeouts and cancellation

The deadline applies cumulatively to the section, not independently to each tool.

Timeout cancels active work, waits for it to settle and ends the section. With error=stop the run ends; otherwise execution may resume at the next section.

Filesystem cancellation is cooperative. User Stop overrides section policies.

The interactive terminal's Terminate tool action cancels only the active Agent process tool. The tool is marked interrupted, and execution waits for cancellation and cleanup before applying the section error policy.

An individually terminated tool causes a nonzero final batch result, including when later tools succeed. If the section deadline expires during termination, normal timeout handling takes precedence.

Stop run cancels the entire execution regardless of section policy.

## Manual skip controls

The live Agent execution monitor provides two explicit recovery actions:

- Skip tool cancels the active tool and continues with the next tool after settlement.
- Skip section cancels the active tool, skips the remaining operations in its section, and continues at the next section after settlement.

Unlike Terminate tool in the interactive terminal, these actions override the ordinary section error policy, including error=stop. Stop run takes precedence over section timeout, which takes precedence over manual skipping.

The active operation is counted as interrupted, not successful. Pending operations that are bypassed count as skipped. A manually interrupted run cannot have an entirely successful result.

Existing changes are not rolled back. Cancellation may require cooperative settlement before execution can continue.

Root guards cannot be skipped. Skip section is unavailable if an unexecuted root guard remains in the current section.

The controls are available only during eligible active Agent operations. They do not apply to Shell or Hotfix.

The monitor reports actual output activity independently of output limits. A silence warning after 30 seconds is informational and does not establish that a process is waiting for input. No automatic cancellation or replay occurs.

### Interactive timeout suspension

For a finite section timeout, the interactive terminal exposes Pause timeout and Resume timeout.

Pausing preserves the remaining cumulative execution time. It does not pause the process itself. Each section has a shared cumulative suspension allowance of 15 minutes, after which the normal timeout resumes automatically.

Closing stdin, terminating the tool or completing the tool releases the suspension. Hiding the popup does not release it. Subsequent tools inherit the remaining execution time and unused allowance.

Automatic prompt detection does not pause deadlines. Whole-run Stop remains effective during suspension.

Previously completed changes are not rolled back.

## Output processing

Raw retains untransformed human-readable output. Processed applies compression, line limits and cumulative section limits.

Processing is ordered: compression, line limiting, then section budget.

Structural metadata is exempt from line truncation but consumes the section budget. Compression groups are preserved as units. Compression never crosses tool boundaries.

The final run footer is outside the section budget. Output limits never stop tool execution.

Retrieve decoding details with `~~:help tool="compression"`.

## Explicit invalidation

A standalone Agent invalidation marker anywhere in the complete source rejects the entire batch before normal parsing or execution. Section policies cannot override it.