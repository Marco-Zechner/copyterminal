# switch-root - Switch to an authorized execution root

## Purpose

Change the active root for subsequent operations within the current Agent batch.

## Syntax

    ~~:switch-root "C:\DevProjects\AnotherProject"

Provide exactly one double-quoted absolute directory path. Backslashes are literal.

## Authorization

The destination must be an existing directory authorized by the user, or a canonical descendant of an authorized directory.

Authorization is evaluated against canonical paths. Unauthorized parents, siblings, nonexistent destinations and junction escapes are rejected.

Use allowed-roots to inspect available authorizations.

## Behavior

- Changes the root used by subsequent tools.
- Reports the previous and new roots.
- Does not grant additional authorization.
- Leaves the previous root unchanged if validation or authorization fails.
- Any failed switch aborts all remaining operations regardless of section error policy.

The user must authorize directories through application controls. Agent tools cannot grant their own root permissions.

Root authorization prevents accidental root switching; it is not a filesystem sandbox.