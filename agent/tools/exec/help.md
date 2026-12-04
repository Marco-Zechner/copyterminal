# exec - Execute one native shell command line

## Purpose

Run lightweight native commands without fenced script payloads. Windows uses PowerShell; Linux uses Bash.

## Syntax

Windows:

    ~~:exec Get-ChildItem -Force
    ~~:exec $value = "a=b"; Write-Output $value

Linux:

    ~~:exec ls -la
    ~~:exec value="a=b"; printf '%s\n' "$value"

## Arguments

The command after the invocation name is raw native shell source, not key=value arguments. A nonempty command is required. Native shell quoting, assignments, pipelines and compound commands are supported.

Use the dedicated rg tool for filesystem searches. An explicit path is required:

    ~~:rg path="." pattern="example"

Direct ripgrep invocations are restricted in exec. On Windows the PowerShell AST identifies statically named rg and rg.exe calls, including quoted paths, call operators and nested script blocks. On Linux a Bash syntax parser identifies statically named rg calls, including common command wrappers and nested calls.

A rejected invocation prevents the entire exec command from running. Linux preflight also rejects malformed syntax, oversized input and failed or timed-out validation. Merely mentioning ripgrep in strings, comments or ordinary arguments is permitted. Dynamically computed commands, aliases and arbitrary indirection are not resolved. This is a workflow restriction, not a security sandbox.

Use pwsh on Windows or bash on Linux for intentional stdin searches or advanced native ripgrep usage. Shell/Bash workspace execution remains unrestricted.

## Behavior

Uses the native script runner in the selected root or home directory. Windows requires PowerShell 7.6 LTS (pwsh.exe); Linux requires native Bash. No startup profiles or legacy interpreter fallback.

Auto keeps stdin available for line-oriented interaction. Non-interactive closes stdin. The Interaction button provides manual access if prompt detection misses a prompt.

On Windows, Auto uses ErrorActionPreference=Stop by default. Reported PowerShell errors or nonzero exit codes fail execution. On Linux, standard Bash exit semantics apply; errexit, nounset and pipefail are not enabled automatically. Ordinary stderr alone is not a failure.

Output streams incrementally. Section deadlines, Stop and Skip use the shared cancellation infrastructure. See the native script tool Help for more details.

## Limitations and errors

Exactly one physical command line. Use pwsh (Windows) or bash (Linux) for multiline scripts.

Rendered multiline edits are retained for correction but rejected during preparation. Following Raw lines are not appended to the command.

Each invocation has independent process state. Commands execute with user permissions, not inside a filesystem sandbox.

Check important command exit codes before dependent operations: $LASTEXITCODE in PowerShell, $? in Bash. A later successful command can conceal an earlier failure.