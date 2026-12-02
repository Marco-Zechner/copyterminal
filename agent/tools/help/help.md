# help - Tool documentation

## Purpose

List registered Agent tools or retrieve authoritative Markdown documentation bundled with the application.

## Syntax

```text
~~:help
~~:help tool="read"
~~:help tool="section"
~~:help tool="compression"
```

## Arguments

- `tool`: Optional exact registered name. Omit it to list all executable tools and documentation topics.
- No other arguments are supported.

## Behavior

- Returns the actual documentation file for the selected name.
- Documentation is resolved through the application's fixed tool registry, independently of the selected project root.
- `section` documents the processor directive; `compression` documents output encoding. Neither is an executable tool.
- Documentation is normal content output and respects the active section's compression and output limits.
- Help does not execute the examples contained in its output.

## Limitations and errors

- Names are case-sensitive. An empty name is not equivalent to omitting the argument.
- Arbitrary file paths, traversal paths and unknown names are rejected.
- Invalid arguments or missing/unreadable bundled documentation produce structured failures and list the valid names.
- Section error policies apply normally.

Use an unrestricted output budget when retrieving complete documentation.

## Hotfix mode

Hotfix uses a separate restricted Help implementation. Select Hotfix mode to retrieve its document-specific tool documentation. Its only target is agent-input, and filesystem or process execution tools are unavailable.

Agent section and compression documentation describes the shared output processing conventions. Unlike Agent execution, Hotfix discards all working-copy changes after any failure, cancellation or timeout. Hotfix has no interactive process controls.