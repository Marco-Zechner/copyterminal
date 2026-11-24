# 08 - Section directives and execution policies

Status: Pending

Source: raw.txt sections 4, 5.4 and 5.5.

Dependencies: 04, 07.

## Objective

Make sections responsible for execution settings and error handling.

## Section configuration

Support:

- title: empty by default.
- maxOutputChars: unlimited by default.
- maxLineLength: unlimited by default.
- truncateDirection: end by default.
- timeout: unlimited by default, milliseconds.
- combineLines: false by default.
- error: stop by default.

Validate types, ranges and allowed values.

Output settings are consumed by later output processor tasks.

## Section lifecycle

- Treat section as a processor directive.
- Create an implicit default section before the first directive.
- Keep settings active until the next section.
- Reset all settings at each new section.
- Close the final section at end of input.
- Keep section titles as metadata rather than extra tool output.
- Preserve history grouping and individual tool statuses.

## Error policies

- stop: stop the entire Agent run.
- skip-section: skip remaining modules in the current section.
- continue-next-tool: execute the next tool.

Apply policies consistently to structured failures, validation failures and thrown errors.

Report skipped and interrupted tools accurately.

## Timeout

- Establish one cumulative wall-clock deadline per section.
- Share the remaining deadline with every tool.
- Check deadlines during long-running filesystem operations.
- Yield or use suitable asynchronous execution where necessary for cancellation.
- Terminate external processes when possible.
- Wait for cancellation or termination before continuing.
- Do not use Promise.race as the sole cancellation mechanism.
- End the section when its deadline expires.
- Stop the entire run for error=stop.
- Otherwise proceed to the next section.

## Renderer

Expose all section settings in the rendered directive.

## Acceptance criteria

- Settings persist across tools and reset at section boundaries.
- All three error policies work.
- Timeouts are cumulative rather than per-tool.
- Timed-out operations do not continue modifying files unnoticed.
- History shows failed, skipped and interrupted operations correctly.

## Verification and commit

Test failures before and after section boundaries.

Test timeout behavior with actual cancellable child processes and long filesystem traversal.

Run regression tests, review the diff and commit.

Suggested commit: Add configurable section execution policies and deadlines