# 02 - Global ignore configuration UI

Status: Completed

Source: raw.txt section 3.2.

Dependencies: 01.

## Objective

Allow the user to edit persistent global ignore rules directly in CopyTerminal.

## Implementation

- Add a collapsible section named Global ignore rules.
- Place it below the main Agent input/paste area.
- Keep it collapsed by default.
- Provide a multiline editor using .gitignore syntax.
- Store its contents in default.gitignore in the application directory.
- Create the file if it does not exist.
- Load saved contents when the application starts.
- Provide explicit save behavior and clear error feedback.
- Resolve the application path independently of the selected project root.
- Use narrowly scoped Electron IPC methods.
- Reuse the shared ignore implementation.
- Apply saved rules to subsequent tree and search operations.
- Do not apply global ignores to unrelated tools.

## Acceptance criteria

- Rules load correctly after restarting the application.
- Editing and saving rules changes tree and search behavior.
- Global rules apply across different selected roots.
- Nested project rules retain the expected precedence.
- all=true bypasses global ignores.
- Saving failures are visible.
- Existing input panel resizing and collapsing still work.

## Verification and commit

Test saving, restarting and switching project roots.

Run the regression suite, review the diff and commit.

Suggested commit: Add persistent global ignore rules editor