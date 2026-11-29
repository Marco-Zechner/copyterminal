# allowed-roots - Inspect authorized execution roots

## Purpose

List the current execution root and the directories that the user has authorized for Agent root switching.

## Syntax

    ~~:allowed-roots

This tool accepts no arguments.

## Behavior

Reports:

- Current execution root.
- Permanently configured allowed roots.
- Temporary allowed roots belonging to this application instance.
- Canonical descendant authorization rules.

Permanent permissions are shared across application instances. Temporary permissions are local to the current session and do not survive restart.

An active root is not necessarily authorized as a future switch destination.

This tool is read-only. It cannot grant, revoke or change authorization.

Unavailable or redirected configured directories are inactive until valid again or removed by the user.