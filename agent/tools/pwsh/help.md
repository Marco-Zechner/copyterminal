# pwsh - Execute a PowerShell script

## Purpose

Run multiline or complex PowerShell scripts using the shared process runner on Windows.

The pwsh tool is unavailable on Linux. Use bash for native Linux scripts. Both tool names are recognized on either platform; using an unavailable tool produces a structured execution failure.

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

Uses the validated PowerShell 7.6 LTS runtime (pwsh.exe), shared with Shell, Exec, Git and live PowerShell diagnostics.

The application's default Auto input policy keeps stdin available and streams native output directly. Recognized input prompts may automatically open the interactive terminal. The Interaction button provides manual access if recognition misses a prompt.

Auto execution starts with ErrorActionPreference=Stop and PSNativeCommandUseErrorActionPreference=false. Unhandled PowerShell errors stop execution by default; native stderr alone does not indicate failure. Explicitly overriding error preferences can change error classification.

For scripts that require immediate stdin EOF or the standard structured diagnostic pipeline, select Non-interactive before Run. The selection applies to the whole run.

The PowerShell host still uses NonInteractive, so Read-Host is unsupported. Console.ReadLine and ordinary native line-oriented input are supported. Applications requiring a real terminal may not work.

No input or EOF is submitted automatically.

Echo & record input includes submitted lines in the interactive terminal and Processed output, including History and copied logs. Disable recording before entering sensitive input. Raw output retains original process output, and programs may independently echo their own input.

PowerShell 7.6 must be installed separately using the official Windows MSI distribution. There is no Windows PowerShell 5.1 fallback.

Scripts run non-interactively, without profiles, in the selected root or home directory, using UTF-8 output and English culture settings.

The application creates temporary script files and cleans them up after execution.

Human-readable output and structured PowerShell diagnostics remain separate. Actual exit codes are propagated.

Nonzero exit codes and reported PowerShell errors fail the tool. Ordinary warning output alone is not necessarily a failure.

Section deadlines and User Stop request process cancellation and wait for settlement.

## Limitations and errors

Each invocation has independent process state. Variables, directory changes and function definitions do not persist to later tools.

Line-oriented interaction is available in Auto. Programs requiring a real terminal may not work.

PowerShell operates with user permissions and is not confined to the selected root.

Check $LASTEXITCODE after important native commands, especially before dependent operations. Use explicit exit codes where necessary.

Native stderr output alone is not necessarily a failure. Check important native command exit codes explicitly. PowerShell error preferences can change how errors are handled.

Use exec for short single-line commands.