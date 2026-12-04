# Task 23 - Cross-platform Linux support

## Motivation

Extend CopyTerminal to support native Linux execution while retaining Windows support.

The user has WSL and access to a bootable Fedora environment. Use WSL for iterative Linux development and native Fedora for final desktop acceptance.

## Supported platforms

- Windows: PowerShell 7.6 LTS.
- Linux: Bash.
- macOS and other platforms are outside the current support scope.

The Windows application does not automatically invoke WSL. The Linux application runs native Linux processes.

## Execution contracts

| Feature | Windows | Linux |
|---|---|---|
| Shell workspace | PowerShell | Bash |
| exec | One-line PowerShell | One-line Bash |
| pwsh | Fenced PowerShell script | Unsupported tool failure |
| bash | Unsupported tool failure | Fenced Bash script |
| git | Git invocation | Git invocation |
| rg | Native ripgrep | Native ripgrep |
| File tools | Supported | Supported |
| Agent | Supported | Supported |
| Hotfix | Supported | Supported |

Both script tools remain recognized by the shared parser and editable in Raw, Tools and Grid on either platform.

Unsupported runtime tools produce structured execution failures governed by the ordinary section error policy. They do not become unknown syntax, invoke another platform or silently substitute an interpreter.

Keep the internal shell mode identifier platform-independent. Initially retain the visible Windows Shell label and use Bash on Linux.

Runtime metadata in execution headers and application information must identify the actual operating system, runtime and detected version.

## Architecture

Reuse the existing Agent scheduler, interaction sessions, output processing, history, execution monitor and Hotfix infrastructure.

Introduce narrowly scoped runtime and platform abstractions where existing implementations are coupled to PowerShell or Windows.

Do not create a second Agent processor or duplicate the renderer.

Preserve Windows behavior unless a deliberate shared-contract change is necessary and verified.

## 23A - Platform audit and architecture

- [x] Inspect repository structure and dependencies.
- [x] Identify Windows-specific production modules.
- [x] Inspect execution, runtime and cancellation contracts.
- [x] Inspect filesystem, authorization and configuration contracts.
- [x] Identify renderer and diagnostic integration points.
- [x] Identify platform-sensitive test coverage.
- [x] Verify remaining Git and filesystem portability assumptions.
- [x] Establish WSL development environment readiness.
- [x] Confirm the implementation boundaries.

### Initial audit findings

Root authorization already distinguishes Windows absolute paths from native paths on other platforms. Directory identity comparisons remain case-sensitive outside Windows.

File operations already use native path resolution, reject symbolic-link traversal, preserve ordinary Unix permission bits during replacement, and restrict Windows-specific rename retries and alternate data stream handling to Windows.

Directory traversal already uses native paths and has some platform-aware Git directory handling.

File registration already handles Windows-specific discrepancies between path and file-handle identity.

Configuration locking uses filesystem operations and process liveness checks. Windows-specific contention errors are conditional.

These areas require targeted verification rather than wholesale replacement.

Shell execution, Agent process tools, runtime discovery, structured PowerShell diagnostics and several renderer paths remain coupled to PowerShell.

The current non-Windows process cancellation fallback only targets the direct parent.

Ripgrep already selects its executable name according to the host platform and passes arguments directly.

The file clipboard already uses native text/uri-list clipboard items. Verify actual Linux support before introducing alternative implementations.

The CLI launcher is largely portable, but its shebang, tracked executable mode and installation behavior require verification.

Instance profiles currently use a shared temporary-directory name. Linux ownership and multi-user isolation require additional consideration.

## 23B - Filesystem portability

- [x] Establish a portable filesystem regression baseline.
- [x] Verify Linux case-sensitive root identity and containment.
- [x] Verify native absolute paths and relative tool paths.
- [x] Verify symlink and non-regular file rejection.
- [x] Verify Unix filenames containing literal backslashes and colons.
- [x] Verify directory ignore behavior and native separators.
- [x] Verify file edits preserve intended Unix permissions.
- [ ] Verify atomic publication and overwrite protection.
- [ ] Verify file registration identity checks.
- [ ] Verify configuration and Git tracking path identity.
- [x] Repair confirmed portability issues without weakening safeguards.
- [x] Complete Windows and Linux filesystem regression.

## 23C - Bash runtime and tool integration

- [x] Define shared runtime selection and metadata contracts.
- [x] Preserve the Windows PowerShell runtime resolver.
- [x] Implement native Linux Bash discovery and version validation.
- [x] Require an absolute, executable runtime path.
- [x] Implement Bash script preparation and cleanup.
- [x] Use UTF-8 scripts with LF line endings and no BOM.
- [x] Preserve incremental stdout and stderr streaming.
- [x] Preserve ordinary Bash exit semantics.
- [x] Register the bash tool and fenced script syntax.
- [x] Reject unsupported platform-specific tools at execution time.
- [x] Route exec, Git and Shell through the active runtime.
- [x] Preserve independent process state for each invocation.
- [x] Preserve closed stdin for noninteractive execution.
- [x] Investigate Bash exec ripgrep misuse prevention.
- [x] Verify the actual runtime and platform in execution headers.
- [x] Complete runtime and protocol tests.

Do not enable set -e, set -u or pipefail implicitly for Bash scripts.

Ordinary stderr output is not by itself a Bash execution failure.

Bash startup must not unexpectedly execute user profile files or BASH_ENV scripts. Review relevant inherited environment settings without unnecessarily discarding the user's PATH and development environment.

The ripgrep misuse safeguard must have an explicit documented scope. Do not present a partial Bash command recognizer as comprehensive static validation.

## 23D - Process lifecycle and interaction

- [x] Establish dedicated process groups for managed Linux processes.
- [x] Validate process-group ownership before group signalling.
- [x] Implement Linux cancellation with bounded settlement.
- [x] Preserve Windows taskkill behavior.
- [x] Handle spawn failure, cancellation races and repeated Stop.
- [x] Verify descendant termination and inherited output pipes.
- [x] Preserve Auto input and Non-interactive input policies.
- [x] Verify line-oriented Bash reads and EOF.
- [x] Preserve prompt observation and interaction transcripts.
- [x] Preserve section timeout and deadline suspension semantics.
- [x] Preserve Skip tool and Skip section behavior.
- [x] Preserve application shutdown settlement.
- [x] Verify live execution monitoring on Linux.
- [x] Complete real Linux process lifecycle tests.

Do not signal an unverified process group or rely on unsafe PID reuse assumptions.

Document the limits of process-group termination, including deliberately detached descendants.

Do not automatically terminate or replay silent commands.

## 23E - Renderer and diagnostics

- [x] Expose trusted platform and runtime information through application IPC.
- [x] Display Bash as the Linux shell workspace label.
- [x] Update runtime-specific descriptions and placeholders.
- [x] Add Bash script rendering in Agent Tools and Grid.
- [x] Indicate unavailable platform-specific tools.
- [ ] Add Bash syntax highlighting and shell file extensions.
- [x] Select exec highlighting according to the actual runtime.
- [x] Preserve Raw, Tools and Grid source round-tripping.
- [x] Implement non-executing Bash syntax diagnostics.
- [x] Map Bash diagnostics without inventing precise source ranges.
- [x] Review wrong-mode detection for Bash lexical contexts.
- [x] Preserve Agent history, output navigation and interaction identity.
- [ ] Avoid applying PowerShell-only output heuristics to Bash scripts.
- [x] Complete renderer and browser regression.

## 23F - CLI and desktop integration

- [x] Verify Linux Electron startup under an ordinary user.
- [x] Preserve Chromium sandboxing.
- [x] Verify native CLI installation and executable permissions.
- [x] Verify launcher shebang and LF line endings.
- [ ] Preserve startup root and multiple application instances.
- [x] Make temporary profile storage safe for multiple Linux users.
- [x] Verify profile recovery and cleanup.
- [ ] Verify text clipboard operations.
- [ ] Verify native file clipboard transfer.
- [ ] Preserve file registration authorization and identity validation.
- [x] Verify application shutdown and desktop lifecycle.
- [x] Document Linux installation requirements.

Do not disable Chromium sandboxing simply to make a development environment start.

Test the existing native file clipboard mechanism before adding a Linux-specific backend.

## 23G - Cross-platform verification

- [x] Complete Windows repository regression.
- [x] Complete WSL Linux repository regression.
- [x] Provide Linux equivalents for platform-specific execution tests.
- [x] Run Electron browser tests in a Linux graphical environment.
- [ ] Verify actual Agent, Bash and Hotfix workflows under Linux.
- [ ] Verify root authorization and filesystem safety manually.
- [ ] Verify interactive input, timeout, Stop and skip recovery.
- [ ] Verify native Fedora desktop and clipboard behavior.
- [x] Update CLI documentation and relevant built-in Help.
- [x] Update SystemPrompt within the normalized 8000-character limit.
- [x] Review final changes and obtain explicit commit authorization.

Platform-specific tests may be conditional, but Linux support must not be established merely by skipping Windows tests.

Use a separate Linux checkout on a native Linux filesystem with independently installed Node dependencies.

Do not reuse Windows node_modules under Linux.

WSL regression is not a substitute for native Fedora desktop acceptance.

No push without explicit user authorization.

## Verification baseline

Task 22 commit: f32839f.

Windows repository regression: 1895 passing tests.

Workspace browser scenarios: 94.
Interaction browser scenarios: 46.
Editor browser scenarios: 10.

The initial platform audit made no production changes.

At the initial audit, Linux compatibility had not yet been established.

## Implementation checkpoint - 2026-12-04

Status: Windows and WSL Linux implementation verified. Native Fedora desktop acceptance remains pending.

### Automated verification

- Windows: 2013 tests discovered, 1955 passed, 58 platform-specific skips.
- Linux: 2013 tests discovered, 1903 passed, 110 platform-specific skips.
- These results combine complete repository runs with successful targeted retests after fixture corrections. They are not a claim that the final source was tested in one uninterrupted full-suite run.
- Workspace browser: 94 scenarios passed on both platforms.
- Interaction popup: 46 scenarios passed on both platforms.
- Editor browser: 10 scenarios passed on both platforms.
- Linux Electron backend: 6 scenarios passed.
- Final Help and ripgrep regression: 21 passed on each platform.
- SystemPrompt: 7827 normalized characters, below the 8000-character limit.

### Linux environment

Development used a separate native-filesystem checkout under WSL Fedora Remix with independently installed Node dependencies.

Verified runtime versions: Node 22.21.1, npm 10.9.4, Bash 5.2.32, Git 2.52.0, ripgrep 14.1.1 and Electron 45.4.1.

The actual application launched through the CLI under WSLg without elevated privileges or disabling Chromium sandboxing. Production Bash execution, live diagnostics, native Agent tools, Unicode input/output, unavailable-tool failure handling and interactive input were verified.

Closing the production application during active Bash execution terminated the main process, shell process and sleeping child, prevented subsequent script execution and removed the temporary instance profile.

These manual desktop checks preceded the final History and profile synchronization; the final profile implementation was subsequently verified by automated Linux tests.

An isolated npm installation of copycli produced a valid executable symlink, executable permissions and the expected launcher process/root. Final native desktop rendering through this installed command was not independently confirmed.

### Remaining limitations and acceptance

- Native Fedora desktop startup and clipboard interoperability require testing.
- WSLg file registration succeeds, but transferring a registered file into Windows ChatGPT was unsuccessful. This does not isolate a defect in the native Linux clipboard implementation.
- No WSL-specific clipboard workaround has been introduced.
- Bash diagnostics provide approximate line-based ranges, not semantic analysis.
- Direct ripgrep detection in exec is static and intentionally limited; it is not a security sandbox.
- Linux cancellation targets managed process groups. Deliberately detached descendants and descendants surviving an exited group leader are outside its guaranteed scope.
- Bash History uses actual output headings rather than PowerShell-specific source planning.
- Unchecked detailed checklist items remain unconfirmed rather than being marked complete without evidence.

### Distribution

The user authorized committing the implementation and creating a clean source ZIP for a Fedora user to test.

Include the executable CLI mode in Git. Distribute the committed source without node_modules, untracked artifacts or Git history.

Do not push without separate authorization. Update the installed Agent SystemPrompt and restart the running Windows application after the commit.
