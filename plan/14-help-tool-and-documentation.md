# 14 - Help tool and authoritative documentation

Status: Complete

Verification: 482 regression tests passed, including 28 Electron integration checks and 11 Help-specific tests. All 15 documentation files verified. Manual discovery, documentation retrieval, invalid lookup and error recovery passed. SystemPrompt reduced to 7463 normalized characters.

Source: raw.txt section 10.

Dependencies: 07, 08, 12, 13.

## Objective

Expose concise authoritative tool documentation to the LLM.

## Documentation

Create help.md inside every actual tool directory.

Include:

- Purpose.
- Syntax.
- Arguments and defaults.
- Behavior.
- Limitations.
- Examples.
- Possible errors.

Document all existing and new tools, including help itself.

Document section separately as a processor directive rather than pretending it is a regular tool.

## Help implementation

Support:

- ~~:help to list available tools.
- ~~:help tool="read" to retrieve specific documentation.

Requirements:

- Resolve names through the predefined registry.
- Return actual help.md contents.
- List valid names when an unknown name is supplied.
- Return structured failures when appropriate.
- Never accept arbitrary filesystem paths.
- Prevent path traversal.
- Add a rendered help tool form.
- Respect section output processing.

## Documentation maintenance

- Update documentation whenever behavior or arguments change.
- Migrate all examples to the new invocation syntax.
- Document compression markers and decoding.
- Document section error and timeout policies.
- Update Agent instructions to point to help rather than duplicating every detail.
- Keep the Agent instructions below the configured 8000-character limit.

## Acceptance criteria

- Help lists every registered actual tool.
- Each tool returns its own documentation.
- Unknown names produce useful errors.
- Arbitrary paths cannot be read through help.
- Documentation matches actual parser and runtime behavior.

## Verification and commit

Add a test ensuring every registered tool has a readable help.md.

Test help lookup and invalid names.

Run regression tests, review the diff and commit.

Suggested commit: Add tool help registry and authoritative documentation