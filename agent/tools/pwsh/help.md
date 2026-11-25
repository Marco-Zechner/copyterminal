# pwsh - Execute a PowerShell script

## Purpose

Run multiline or complex PowerShell scripts using the shared process runner.

## Syntax

Use one fenced script block after the invocation:

```text
~~:pwsh
```
```powershell
$files = Get-ChildItem -File
$files | Select-Object Name, Length
```

## Arguments

No header arguments are supported. The entire script is supplied in one fenced payload block.

## Behavior

Despite its name, this tool uses Windows PowerShell 5.1 (powershell.exe), not PowerShell 7.

Scripts run non-interactively, without profiles, in the selected root or home directory, using UTF-8 output and English culture settings.

The application creates temporary script files and cleans them up after execution.

Human-readable output and structured PowerShell diagnostics remain separate. Actual exit codes are propagated.

Nonzero exit codes and reported PowerShell errors fail the tool. Ordinary warning output alone is not necessarily a failure.

Section deadlines and User Stop request process cancellation and wait for settlement.

## Limitations and errors

Each invocation has independent process state. Variables, directory changes and function definitions do not persist to later tools.

No interactive input. Do not rely on prompts.

PowerShell operates with user permissions and is not confined to the selected root.

Check $LASTEXITCODE after important native commands, especially before dependent operations. Use explicit exit codes where necessary.

For Git, avoid blanket $ErrorActionPreference="Stop" because native stderr warnings may be treated as errors by Windows PowerShell.

Use exec for short single-line commands.