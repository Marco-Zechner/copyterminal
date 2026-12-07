# CopyTerminal CLI

CopyTerminal can be launched from any directory using the global `copycli` command.

## Requirements

CopyTerminal supports Windows and Linux. Both platforms require Node.js, npm, installed application dependencies, Git and ripgrep. Windows uses PowerShell 7.6 LTS; Linux uses native Bash.

See [README.md](README.md) for installation requirements.

### Windows runtime

Install PowerShell using the official Windows MSI distribution. For example, from an external PowerShell window:

```powershell
winget install --id Microsoft.PowerShell --exact --source winget --installer-type wix
```

The installed runtime must be a stable PowerShell 7.6.x release.

CopyTerminal discovers and validates the standard Program Files installation of pwsh.exe. Arbitrary project-local executables and PATH-based discovery are not supported.

Shell, Agent process tools and live PowerShell diagnostics share the validated runtime. Execution headers report its version.

### Linux runtime

Linux requires native Bash at /usr/bin/bash or /bin/bash and a working graphical desktop environment. The Bash workspace, Agent bash tool, exec and Git use native Linux execution. Live Bash diagnostics perform non-executing syntax checks.

The pwsh tool is unavailable on Linux, and the bash tool is unavailable on Windows. Both remain recognized by the shared Agent parser. Unsupported tools produce structured failures governed by section error policies.

Execution headers report the platform, runtime and detected runtime version. The internal shell mode is displayed as Shell on Windows and Bash on Linux.

## Interactive execution

The workspace defaults to the Auto input policy. The native shell workspace and supported Agent pwsh/bash/exec processes start with stdin available and the direct native output transport.

Likely input prompts automatically open the interactive terminal. The Interaction button is available during execution even when prompt recognition misses an input request.

The terminal supports line-oriented input, optional input recording, explicit EOF, hiding, dragging and resizing. Hiding does not stop the original process. Stop run cancels the entire execution. In Agent mode, Terminate tool cancels only the active process tool and follows its section error policy after termination settles.

Echo & record input is enabled by default. Submitted lines then appear in the terminal and Processed output, including History and copied Processed logs. Disable recording before entering sensitive input. Raw output preserves the original process output. Programs may independently echo their own input regardless of this setting.

Recorded input participates in Agent compression and output limits, but is not counted as original process output or passed to test-result detection.

The Non-interactive input policy is available for scripts that expect immediate stdin EOF or, on Windows, require the standard structured PowerShell diagnostic pipeline. Select the policy before Run. Git retains its standard non-interactive execution behavior.

On Windows, Auto uses ErrorActionPreference=Stop by default, so unhandled PowerShell errors may terminate scripts earlier than under Non-interactive execution. Explicit error preference overrides can affect failure detection. Linux retains ordinary Bash exit semantics without automatically enabling errexit, nounset or pipefail.

Automatic prompt detection is heuristic. No input, EOF or cancellation is automatically initiated solely because a program appears to be waiting.

Finite Agent section deadlines can be explicitly paused and resumed from the interactive terminal. A cumulative 15-minute suspension allowance per section limits the extension. The process itself continues running. Closing input, terminating or completing the tool releases the suspension; hiding the popup does not.

### Live execution monitor

An execution monitor appears below the main toolbar during Shell and Agent runs. It is initially collapsed and can be expanded without interrupting execution. Its expanded preference is retained during the application session.

The monitor displays the current operation, elapsed execution time and, for Agent, progress based on settled operations. Expanded details show the section, available command preview, current tool duration, time since actual output, remaining section timeout, input availability and operation outcomes.

Failed, interrupted and skipped operations contribute to settled progress without being counted as successful. Shell does not display Agent operation counts or section deadlines.

After 30 seconds without actual tool output, the monitor displays an informational silence warning. This does not establish that the process is blocked or waiting for input. Open input indicates availability, not active consumption.

Telemetry is retrieved independently of output compression and section budgets. Delayed telemetry is reported separately after two seconds without a snapshot response. Synchronous backend work may temporarily delay monitoring.

The monitor never automatically sends input, closes stdin, cancels or replays commands. It disappears when execution finishes. Hotfix retains its separate execution lifecycle.

### Explicit Agent recovery controls

Skip tool and Skip section are available beside the monitor, including while it is collapsed.

- Skip tool requests cancellation of the current tool and continues with the next operation after settlement.
- Skip section requests cancellation of the current tool, skips remaining operations in that section and continues at the next section.
- Terminate tool in the Interaction popup retains its existing section error-policy behavior.
- Stop cancels the entire execution.

Manual skip operations override ordinary section error policies, including error=stop. Stop and section timeout take precedence over a pending skip.

The current operation is marked interrupted. Operations that never start because of Skip section are marked skipped. A run containing a manual skip reports a nonzero result even when subsequent operations succeed.

Existing changes are not undone. Cancellation remains cooperative where required, and subsequent operations do not start until cancellation settles.

Root guards cannot be skipped. Skip section is disabled when the current section contains an unexecuted root guard. Requests are validated against the active run, section and tool to prevent a delayed request from cancelling a subsequent operation.

Both skip controls are disabled while a request is pending or cancellation is settling. A rejected request is reported beside the monitor. Stop remains independently available.

Shell and Hotfix do not expose Agent skip controls. Hotfix publication remains atomic.

### Native ripgrep searches

Agent mode provides a dedicated native ripgrep tool:

    ~~:rg path="." pattern="class Mesh|struct Mesh" context=6
    ~~:rg path="src" pattern="SetVerticesPC" globs='["*.h","*.cpp"]'

Both path and pattern are required. The selected path must exist within the current Agent root. Standard input is unavailable under both input policies.

Ripgrep must be installed and discoverable through an absolute directory on the application's PATH. Relative PATH directories are ignored.

The native tool uses ripgrep's own regex engine, ignore rules and traversal behavior. It does not load CopyTerminal's default.gitignore or inherit the built-in search tool's scan and file-size limits. Use explicit targets and finite section deadlines for potentially expensive searches.

Exit code 1 means no matches and does not fail the tool. Actual search failures continue to follow the selected section error policy.

Direct, statically identifiable ripgrep invocations inside exec are rejected before the command line executes, even when a path is supplied. Windows uses PowerShell AST inspection; Linux uses Bash syntax inspection. Dynamic command names, aliases and arbitrary indirection are outside the safeguard's guaranteed scope.

Use pwsh on Windows or bash on Linux for intentional stdin searches and advanced native ripgrep options. Native Shell/Bash workspace execution remains unrestricted. The restriction prevents accidental misuse; it is not a security boundary.

See built-in Help for rg and exec for the complete contracts.

### Historical interaction transcripts

Completed executions retain individual transcripts for relevant interactive processes. Agent transcripts are associated with their original tools; Shell transcripts are associated with their original run.

Expand the corresponding History entry and select Transcript to open a separate read-only viewer. Copy transcript copies the retained text without loading or executing the historical command.

Transcripts are retained independently of ordinary Processed output budgets, including zero-character section budgets. Each execution retains up to 16 relevant sessions, and each transcript retains up to 65,536 UTF-16 code units. Earlier omitted data is indicated explicitly.

Archives are in memory and follow the existing five-run History retention policy. They are not restored after an application restart.

Disable Echo & record input before submitting sensitive information. The application does not locally record unrecorded input, but a program may still emit that information independently.

The interactive terminal uses redirected streams, not a pseudoterminal. Programs requiring a real console or TTY may not work. PowerShell Read-Host is unsupported.

Windows PowerShell 5.1 may remain installed but is not used as a fallback. CopyTerminal does not install or upgrade PowerShell automatically.

Restart CopyTerminal after installing or upgrading the runtime.

## Installation

Run from the CopyTerminal project directory after installing the required runtimes:

```sh
npm install
npm link
```

The npm installation prefix must be writable and its command directory must be on PATH.

This registers `copycli` in the global npm command directory.

## Usage

Open PowerShell in the directory you want to use as the CopyTerminal root:

```powershell
cd C:\DevProjects\MyProject
copycli
```

CopyTerminal starts with `C:\DevProjects\MyProject` as its root.

On Linux, use the same command from a native Bash terminal:

```bash
cd ~/DevProjects/MyProject
copycli
```

The command launches a detached Electron process, so the originating terminal can be closed independently.

## Normal development startup

```powershell
npm start
```

This restores the last saved root instead of using the CopyTerminal installation directory.

On the first launch, the user's home directory is used.

## Persistence

- Selecting a folder with Browse saves it immediately.
- Manually changing the root and committing it with Enter, focus departure or Run saves it.
- A CLI startup directory overrides the saved root for that launch.
- Launching and executing commands with `copycli` does not overwrite the saved root unless the user explicitly changes the selected directory.
- An unavailable saved root is not automatically overwritten by the fallback directory.
- Root settings are stored in Electron's user-data directory, independently of the project repository.

## Controlled Agent root management

Agent batches support three additional tools:

    ~~:verify-root "C:\DevProjects\FirstProject"
    ~~:switch-root "C:\DevProjects\SecondProject"
    ~~:allowed-roots

Verify-root asserts the current root without changing it. Switch-root changes the active root for subsequent operations and updates the application's ROOT field. Allowed-roots lists current and authorized roots without modifying permissions.

Both root guards require exactly one double-quoted absolute directory path. Unlike key/value arguments, backslashes are literal, including UNC prefixes and trailing directory separators.

A failed verification or switch aborts the entire batch, even in a section configured to continue after ordinary tool failures.

### Managing permissions

Open Allowed roots in the application Menu.

- Add permanent root opens a native directory picker. Permanent permissions are shared between instances and survive restart.
- Selecting a root through Browse or committing a manually entered root with Enter, focus departure or Run grants temporary permission for that instance after successful validation and persistence.
- Editing the root field does not grant authorization until the selection is committed.
- Temporary permissions expire on application restart and can be revoked independently of permanent permissions.
- Reload permissions refreshes the displayed authorization lists. The authorization service reads permanent configuration again before each switch.
- An authorized directory includes its canonical descendants, but not unrelated parents, siblings or junction destinations outside authorized directories.
- Removing authorization does not delete files or interrupt an operation already executing.
- An unavailable or redirected authorization remains listed but inactive.

Launching through copycli or restoring the previously saved root does not grant temporary authorization. Selecting an initial root and authorizing it as a future switch destination are separate actions.

Agent switches change the current instance's active root without modifying the saved startup preference or adding permission. History records the initial root, successful transitions and final root. Loading History does not select or authorize its historical root.

### Git tracking

A batch that visits multiple Git repositories increments the run counter once per distinct repository observed on entry. Visiting another directory within the same repository does not increment its counter again.

Multi-root footers report repository-specific tracking information. Read-only classification remains conservative and applies to the complete batch.

### Safety boundary

Controlled root management prevents accidental changes of execution root. It is not a filesystem sandbox. Native shell commands, Exec, Git and the supported script tool retain their existing filesystem capabilities.

Agent tools cannot grant additional authorization through the root management interface. Do not circumvent a denied root switch using other tools.

For exact syntax and behavior, use the built-in Help for verify-root, switch-root, allowed-roots and section.

## Native file clipboard transfer

Agent batches can register an existing file for explicit native clipboard transfer:

    ~~:copy-file path="artifacts/screenshots.zip"

Create archives using native platform tools before registering them. ZIP archives, images, text files and other regular files are supported.

Registration does not create an archive, change the clipboard or upload anything. After execution completes, click the highlighted Copy file button beside the ordinary Copy button, then paste into a receiving application using Ctrl+V. Alternatively, click Show file to reveal the registered file in the native file manager for drag-and-drop. Both buttons expose the registered filename, path and size in their tooltips.

The latest successful registration in an execution wins. A failed registration does not replace an earlier successful reference. Registration availability is independent of Processed output limits.

Each application instance retains its own registrations within the five-run History lifecycle. Loading a historical execution restores its file reference, not a stored copy of the file. References are not persisted across application restarts.

Files must be within the execution root at registration time. Missing files, directories, symbolic links and junctions are rejected. Windows alternate data streams are also rejected. Switching roots does not retarget previously registered paths.

CopyTerminal rechecks authorization, file identity and SHA-256 contents before copying or revealing a registered file. Loading History does not grant additional root permissions. Missing, changed, replaced or no-longer-authorized files cannot be copied or revealed.

The receiving application opens the referenced file independently, so changes after validation remain possible. Keep registered artifacts available and unchanged until the receiving application has consumed them.

CopyTerminal uses Electron's native clipboard and file manager reveal APIs without an additional native helper. ZIP and PNG transfer have been verified with Windows Explorer and the tested ChatGPT client. Native Fedora file copying reportedly works, but pasting into ChatGPT under Wayland was unsuccessful. Drag-and-drop from the file manager works. WSLg-to-Windows file transfer was also unsuccessful during testing. Show file requests native file selection where supported, but does not confirm that the desktop selected the file.

Ordinary Copy continues to copy text. Registered files are never automatically deleted.

For exact syntax and safeguards, use built-in Help for copy-file.

## Agent input Hotfix mode

The Hotfix workspace repairs the current Agent document without executing it or modifying project files. The copycli launcher requires no additional arguments.

Paste a standalone Hotfix document, or append one after a complete Agent batch:

    @hotfix-start
    ~~:read path="agent-input"
    @hotfix-end

Combined paste separates the two documents and selects Hotfix mode. Use Agent Raw with empty input prefix and suffix for combined paste. Native combined paste requires complete editor selection. Malformed or ambiguous extraction leaves the existing documents unchanged.

Explicit Paste replaces existing Hotfix instructions without confirmation. Replacing an existing Agent document through combined paste from Hotfix mode retains its separate confirmation.

Supported tools are read, search, replace, overwrite-lines, patch, echo and help. The only document target is agent-input. Filesystem paths, process execution, Git and root management are unavailable.

Fix executes against an isolated working copy. Subsequent reads and searches observe preceding successful edits. Any tool failure, timeout or cancellation prevents publication, even when section policies permit continued diagnostic execution.

Successful publication requires the original Agent document and its revision to remain unchanged. Corrections must preserve Agent prefix and suffix content. Move affected fragments into Raw before repairing them. Corrections exceeding editor undo retention are rejected.

Successful Fix, including read-only execution, clears Hotfix instructions and returns to Agent Raw. The corrected document is not automatically executed. Failed, cancelled and rejected corrections retain their instructions.

Agent syntax validation is advisory. Successful textual repairs may leave syntax errors or explicit invalidation markers. Invalidation must be removed explicitly through a guarded correction.

Successful document changes are applied as one canonical undo operation. Keyboard undo and redo restore the exact original and corrected source. Selection and scrolling are retained where possible.

Hotfix has its own History entries and copyable Raw and Processed output. Loading History restores instructions, not the historical Agent target. Duplicate execution protection compares both the instructions and original target.

Use Hotfix Help for supported tools and section behavior. Section deadlines are cumulative; expensive worker operations can be interrupted. Interactive timeout suspension is unavailable in Hotfix. Output limits affect visibility, not correction execution.

Hotfix does not increment ordinary repository execution counters or change the selected root. Documents and History remain local to the application instance.

## Workspace Find and Replace

Use Find to locate or manually edit workspace text without executing commands, invoking Agent file tools or creating a Hotfix.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+F | Open Find for the focused workspace document |
| Ctrl+H | Open Find and Replace |
| Enter | Next occurrence from a Find or replacement field |
| Shift+Enter | Previous occurrence |
| Ctrl+Enter | Replace current from a Find or replacement field |
| Escape | Close Find and restore editor focus |
| Ctrl+Z / Ctrl+Y | Undo / redo canonical edits in the affected editor |

The Find button also opens the panel. Use the target selector to choose the active input, displayed execution output, Prefix output or Suffix output.

### Search targets and scopes

Shell, Agent and Hotfix input support Find and Replace. Shell and Agent additionally support Entire input, Prefix only, Raw only and Suffix only scopes. Hotfix does not expose nonexistent input fragments.

Editable output prefix and suffix are separate Find and Replace targets. Ctrl+F or Ctrl+H while focused in either fragment selects that fragment automatically.

Actual Raw and Processed execution output is read-only. Ctrl+H from execution output opens input replacement instead. Find does not modify stored History records or registered files.

Agent and Hotfix Tools and Grid views are searched using their effective canonical source. Explicit navigation or replacement may safely synchronize the input to Raw. Output fragment replacement does not change the selected input view.

### Matching and replacement

Matching is literal and case-insensitive by default. Enable Aa for case-sensitive matching. Spaces, quotes, backslashes, Unicode and multiline queries are supported. Regular expressions and whole-word matching are not currently available.

Changing case sensitivity retains the selected occurrence when possible. If it disappears, the closest preceding surviving occurrence is selected, or the first remaining occurrence when there is no predecessor.

Replace current changes one occurrence and advances. Ctrl+Enter provides the same guarded operation. Replace all operates once on the original matching set. Replacement expressions such as dollar references are treated literally. An empty replacement deletes matching text.

Replace all must affect only one independent editor region. If matching text occurs in multiple input regions, choose an explicit region scope before replacing all occurrences. Replacements that would alter implicit input boundaries or merge physical line endings are rejected.

Successful replacements preserve unrelated physical source and create one undoable edit in the affected editor. Newly inserted line endings follow that editor's existing convention. Closing Find after replacement restores focus to the modified editor where possible.

Shared input or output fragments retain their existing sharing behavior. Editing a shared fragment also updates the corresponding fragment in the other mode.

Replacement is unavailable while execution or preparation locks the workspace. Stale results are rejected, and replacements exceeding the canonical editor's undo retention budget are not applied.

### Limits and streaming

Search supports documents up to 5,000,000 UTF-16 code units, queries up to 4,096 code units and up to 50,000 retained matches. Replace all is disabled when the search is incomplete.

Exact character highlighting is limited to documents of 250,000 code units and the first 1,000 matches plus the current match. Larger documents use current-match line decoration and exact editor selection. Very long lines may have limited horizontal positioning.

Output search refreshes as streaming output is displayed. The existing selected occurrence and viewport are preserved where possible. Switching between Raw and Processed output searches the newly displayed representation.

Interaction transcript search is not currently supported.

### Workspace layout

The top toolbar contains execution controls, Find, Guide Prompt and Raw/Tools/Grid input selection. The bottom toolbar contains output character and line counts, Copy, Skills, contextual Reminders when available, Copy file, Show file, Processed/Raw output selection and Clear.

Both bars wrap in narrow windows. The bottom bar occupies normal layout space and does not overlay the editors. Closing Find returns its occupied space to the workspace.

Paste and ordinary Copy use matching blue styling. Copy file is highlighted in yellow and Show file in green when available. Both file actions use compact labels without filenames.

## Extensions

The ordinary copycli launcher starts a desktop instance using the shared application extension settings. No additional CLI arguments are required.

Open Extensions in the Menu to inspect, choose, create or reset the independently configured Tools, Skills and Reminders storage directories. Changing a location does not move its files or authorize that directory as an Agent project root.

Extension configuration, tool approval and reminder policy are shared between instances using the same application data. Execution History, active documents, temporary root permissions and context selections remain instance-local.

### Dynamic tools

Agent discovery and authoring use the extensions tool:

    ~~:extensions action=list
    ~~:extensions action=create-tool id="example-tool" expectedRoot="ABSOLUTE_TOOLS_ROOT"
    ~~:extensions action=validate-tool id="example-tool"

Replace the illustrative root with the exact configured Tools directory. Use current Help for the full argument contract.

Definition validation does not grant executable approval. Review generates and copies a prompt containing an inventory for external inspection. Only the user can enable an executable tool through explicit native confirmation of its verified fingerprint.

Approved standalone and skill-associated tools share one executable identity namespace. Use current Agent Help to discover available invocations and retrieve their individual documentation.

Observed bundle changes invalidate approval. Restoring previous contents does not restore revoked trust. The application verifies authorization and stages a complete temporary bundle copy before each invocation. Workers retain ordinary user permissions; this is version isolation, not a security sandbox.

The initial dynamic runtime is non-interactive Node.js on Windows and Linux.

### Skills

Discover reusable procedures through compact descriptions:

    ~~:extensions action=list-skills
    ~~:extensions action=search-skills query="github"
    ~~:extensions action=get-skill id="github-repository-workflow" lod=1

The illustrative skill ID must refer to an installed bundle. Retrieve only the detail level needed: LOD2 for discovery, LOD1 for intermediate context and LOD0 for complete instructions.

The Skills button beside Copy also opens a manual browser for completed output. Preview and attach a document to retain its exact version and descriptive associated-tool references in that History entry.

Attached skills are separately labelled JSON context in copied output, not original execution output. Viewing an attachment does not silently reload a newer installed version. Skill retrieval and associated-tool references never grant executable approval.

### Contextual reminders

Reminders are evaluated locally after eligible Agent executions. The initial native-file-tool detector identifies narrow literal PowerShell and Bash file modifications that may be better expressed through dedicated file tools.

Detection is heuristic, bounded and advisory. It never executes inspected scripts or independently changes execution outcomes. Legitimate complex transformations can still require native scripts.

Use Extensions in the Menu to control global and individual enable settings. Cooldowns persist across restarts and count intervening completed Agent runs. New and modified installed guidance is observed by future eligible executions without restarting.

The Reminders button appears for completed output containing retained guidance. It displays the triggering invocation, reason and guidance. Individual inclusion controls affect only the selected History entry.

Ordinary Copy appends included reminders as separately labelled JSON context after the original transcript and any attached skills. Raw and Processed output remain unchanged. Viewing, excluding or copying historical guidance does not reset a cooldown or alter the installed reminder.

### Extension authoring and examples

See [the extension infrastructure documentation](extensions/README.md) and built-in Help for extensions for the complete contracts and current limitations.

Portable source examples are provided in [examples/skills](examples/skills/README.md) and [examples/reminders](examples/reminders/README.md). Install only the examples you intend to use. No example is automatically installed or approved.

## Uninstalling the global command

Run from any directory:

```powershell
npm unlink --global copyterminal
```