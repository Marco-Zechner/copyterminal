# 07 - Agent parser and invocation syntax

Status: Completed

Source: raw.txt sections 1, 2 and 12.

Dependencies: 04.

## Objective

Introduce the new invocation prefix and robust parsing without damaging literal content.

This is a breaking protocol change.

## Invocation syntax

- Centralize the invocation prefix as ~~:.
- Migrate every existing tool.
- Recognize section as a processor directive, not a regular tool.
- Reject unknown ~~: invocations explicitly.
- Do not execute legacy colon-prefixed invocations.
- Recognize tool invocations only inside the Agent boundary markers.
- Never execute tool-like text inside code fences.

## Structural normalization

Support:

- CRLF, LF and CR.
- Arbitrary surrounding blank lines.
- Leading and trailing whitespace on structural lines.
- Optional escaping backslash before structural markers.
- Optional trailing continuation backslash on structural lines.
- Arguments wrapped in one pair of inline Markdown backticks.

Support the consistent escaped-line transport format described in raw.txt.

Detect transport escaping globally and remove only the detected transport layer.

Preserve preceding literal backslashes.

Avoid guessing when the transport format is ambiguous.

## Code fences

- Support opening fences of three or more backticks.
- Require closing fences of at least the opening length.
- Allow shorter nested fences within payloads.
- Preserve literal payload content.
- Handle malformed and missing fences explicitly.

## Arguments

- Support quoted values containing spaces.
- Support escaped quotation marks.
- Support booleans and numeric values.
- Support hyphenated argument names and values.
- Reject malformed and duplicate arguments.
- Preserve raw command text for the future exec tool.
- Maintain compatibility with existing tool argument contracts.

## Renderer integration

- Update ui/agent-source.js and affected renderers.
- Preserve complete raw input and source ranges.
- Do not normalize unchanged source when switching views.
- Preserve text modules and Agent boundary markers.
- Update existing examples and tests to the new invocation syntax.

## Acceptance criteria

All parser acceptance tests in raw.txt section 12 pass.

Additional tests cover literal backslashes, malformed arguments, nested fences and unchanged raw/rendered round trips.

## Verification and commit

Test every existing tool using the new syntax.

Update the CopyTerminal Agent instructions to reflect the breaking protocol change.

Run regression tests, review the diff and commit.

Suggested commit: Introduce new agent invocation syntax and robust parsing