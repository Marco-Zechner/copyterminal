# git - Execute a Git command

## Purpose

Run Git through the shared native process infrastructure: PowerShell on Windows, Bash on Linux.

## Syntax

```text
~~:git status --short
~~:git diff --stat
~~:git log -1 --oneline
```

## Arguments

Raw inline Git arguments. Do not include the leading git executable name.

A nonempty command is required. Quotes, flags and paths are interpreted by the native shell and Git.

## Behavior

Runs `git` followed by the provided argument text in the selected root or home directory.

Uses the same process execution, streaming, timeout and cancellation infrastructure as the native script tool (pwsh on Windows, bash on Linux).

Actual Git exit codes are propagated. Nonzero codes produce structured failures.

## Limitations and errors

Requires Git to be installed and accessible to the process. No interactive input.

Git grep exit 1 means no matches; Git diff --exit-code exit 1 means differences exist. These are still nonzero tool results and participate in section error policies.

Stderr warnings alone are not necessarily failures.

Commands run with user permissions. The selected root is a working directory, not a sandbox.

Stage explicit files and inspect status and diffs. Commit, push, reset, rebase and history rewriting require authorization.