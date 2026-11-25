# echo - Emit plain text

## Purpose

Add a human-readable message to Agent output.

## Syntax

```text
~~:echo Starting verification
~~:echo "Verification complete"
```

## Arguments

Everything after the invocation name is raw inline text, not key=value arguments.

## Behavior

Trims surrounding whitespace and removes one matching pair of outer single or double quotation marks, if present.

Emits the resulting text with a line ending. Does not evaluate PowerShell expressions, expand variables or execute commands.

## Limitations and errors

One physical invocation line. Subsequent lines are separate Agent input.

An empty message is allowed. Non-text direct tool arguments fail.

Output is subject to section processing.