# verify-root - Verify the current execution root

## Purpose

Assert that the active execution root matches an existing absolute directory.

Verification compares canonical directory identities instead of raw path strings.

## Syntax

    ~~:verify-root "C:\DevProjects\copyterminal"

Provide exactly one double-quoted absolute directory path. Backslashes are literal; paths containing spaces and trailing directory separators are supported.

## Behavior

- Resolves the expected and current directories canonically.
- Accounts for equivalent separators, directory aliases and Windows path casing.
- Reports the expected and actual roots if verification fails.
- Does not change the root or grant authorization.
- A failed verification aborts all remaining operations regardless of section error policy.

Use this tool before operations that depend on a particular project root.

Root verification is not a filesystem sandbox.