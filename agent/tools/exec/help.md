# exec - Execute one PowerShell command line

## Purpose

Run lightweight PowerShell commands without fenced script payloads.

## Syntax

```text
~~:exec Get-ChildItem -Force
~~:exec $value = "a=b"; Write-Output $value
~~:exec 1..5 | ForEach-Object { $_ * $_ }
```

## Arguments

The command after the invocation name is raw PowerShell source, not key=value arguments. A nonempty command is required.

Pipelines, expressions, quotes, assignments, semicolons and native commands are supported, except for direct ripgrep invocations.

Use the dedicated rg tool for filesystem searches. An explicit path is required:

    ~~:rg path="." pattern="example"

Direct invocations of rg and rg.exe are rejected even when a filesystem path is supplied. This also covers statically named calls using quoted executable paths or the PowerShell call operator.

The restriction uses PowerShell's AST before executing the command line. If a prohibited invocation is present, none of the commands on that line execute. This includes statically identifiable calls inside nested script blocks.

Merely mentioning ripgrep in a string, comment or command argument is permitted. Dynamically computed commands and aliases are not resolved. This is a workflow restriction, not a security sandbox.

Use pwsh for intentional stdin searches or advanced ripgrep options. Shell mode remains unrestricted.

## Behavior

Uses the same PowerShell execution infrastructure as pwsh.

Runs PowerShell 7.6 LTS (pwsh.exe), without profiles, in the selected root or home directory. Output is streamed using UTF-8 and English culture settings.

The default Auto input policy keeps stdin available for line-oriented interaction. Likely prompts may automatically open the interactive terminal, which is also available manually.

Auto execution uses ErrorActionPreference=Stop by default. Select Non-interactive before Run if the script requires immediate stdin EOF or the standard structured diagnostic pipeline.

See the pwsh tool help for interaction limitations and error-handling details.

The official Windows MSI installation of PowerShell 7.6 is required. There is no legacy interpreter fallback.

Reports actual process exit codes and structured PowerShell diagnostics. A nonzero exit code or reported PowerShell error fails the tool.

Section deadlines and User Stop cancel the process using the shared process cancellation mechanism.

## Limitations and errors

Exactly one physical command line. Use pwsh for multiline scripts.

Rendered multiline edits are retained for correction but rejected during preparation. Following Raw lines are not appended to the command.

Every invocation starts a separate process. Variables, changed directories and other process-local state do not persist across invocations.

Commands run with user permissions, not inside a filesystem sandbox. Avoid interactive prompts and unauthorized operations.

For important native commands, explicitly check $LASTEXITCODE before dependent operations. A subsequent successful native command can replace an earlier exit code.