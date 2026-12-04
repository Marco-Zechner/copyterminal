# bash - Execute a Bash script

## Purpose

Run multiline or complex Bash scripts using the shared process runner on Linux.

The bash tool is unavailable on Windows. Use pwsh for native Windows scripts. Both tool names are recognized on either platform; using an unavailable tool produces a structured execution failure.

## Syntax

Use one fenced script block after the invocation:

    ~~:bash
    ```bash
    for file in *.txt; do
        printf '%s\n' "$file"
    done
    ```

## Arguments

No header arguments are supported. The entire script is supplied in one fenced payload block.

## Behavior

Uses the validated native Linux Bash executable, shared with the Linux Shell backend, exec and Git.

Scripts execute in independent processes in the selected root or home directory. Temporary script files use UTF-8 without a BOM and LF line endings and are cleaned up after execution.

Bash starts without profiles or inherited startup scripts. Standard Bash exit-status, pipeline and error-handling semantics apply. The application does not automatically enable errexit, nounset or pipefail.

The default Auto input policy keeps stdin available for line-oriented interaction. The Interaction button provides manual access to the input session. Non-interactive execution closes stdin.

This is not a real terminal or TTY. Programs that require one may not work.

No input or EOF is submitted automatically during interactive execution.

Echo & record input includes submitted lines in the interactive terminal and Processed output, including History and copied logs. Disable recording before entering sensitive input. Programs may independently echo their own input.

Stdout and stderr are streamed incrementally. Ordinary stderr alone does not fail execution. Nonzero process exit status, process errors and cancellation produce failures.

Section deadlines, Stop and Skip use the shared cancellation infrastructure. Ordinary descendants in the managed Linux process group are targeted together. Deliberately detached descendants can escape that group.

## Limitations and errors

Each invocation has independent process state. Variables, functions and changed directories do not persist to later tools.

Commands run with user permissions. The selected root is a working directory, not a sandbox.

Check important command exit statuses before performing dependent operations. Use explicit exit codes where necessary.

Use exec for short single-line commands, rg for ordinary filesystem searches, and bash for intentional stdin searches or advanced native ripgrep usage.