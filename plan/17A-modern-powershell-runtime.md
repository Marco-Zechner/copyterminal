# 17A - Modern PowerShell runtime

Status: Complete

Dependencies: 16B, 17.

## Objective

Replace the Windows PowerShell 5.1 execution dependency with modern PowerShell 7.6 LTS.

Use the same validated PowerShell executable for all execution and live syntax diagnostics.

Keep this migration independent of interactive input implementation.

## Runtime installation

PowerShell 7 is an external application prerequisite, not an npm dependency.

Use the official Microsoft distribution. Prefer the standard MSI installation on Windows for predictable executable discovery.

The expected standard installation directory is:

    C:\Program Files\PowerShell\7

Do not install or upgrade the runtime automatically from CopyTerminal.

Do not uninstall Windows PowerShell, which remains a Windows operating system component.

## Runtime discovery

Introduce one shared runtime discovery module.

Requirements:

- Resolve a trusted absolute executable path.
- Support the standard PowerShell 7 installation.
- Consider other legitimate installations discovered through the environment.
- Do not select an executable from the current project directory.
- Verify that the executable is PowerShell 7.6 LTS or another explicitly supported modern release.
- Reject preview builds unless deliberately supported.
- Cache validated runtime information per application instance.
- Expose the selected runtime version and path for diagnostics.
- Report missing or unsupported runtimes clearly.
- Do not silently fall back to Windows PowerShell 5.1.

Use dependency injection for runtime discovery tests.

## Execution integration

Update:

- shell/index.js
- agent/tools/process-tool.js
- shell/diagnostics.js
- shell/powershell.js where behavior requires adjustment.

Shell, pwsh, exec and Git must retain their existing working directory behavior.

Keep the temporary-script architecture and structured diagnostic capture unless migration testing establishes a concrete reason to change them.

Preserve no-profile and non-interactive execution for this task.

Do not keep stdin open yet.

## Diagnostic integration

Live syntax diagnostics must use the same PowerShell generation as actual execution.

Preserve:

- Parse-only behavior.
- Bounded execution time and output.
- Cancellation.
- UTF-16 diagnostic ranges.
- Conservative restrictions on external parse-time dependencies.
- Separation between source data and executable validator code.

Adapt module discovery restrictions to the modern runtime.

Test modern PowerShell syntax that is not supported by Windows PowerShell 5.1.

## Compatibility investigation

Compare existing behavior with the modern interpreter before making broad changes.

Investigate:

- Native command argument handling and quoting.
- PowerShell error formatting.
- ErrorRecord classification.
- Native stderr warnings.
- LASTEXITCODE behavior.
- Terminating and nonterminating errors.
- UTF-8 output and script encoding.
- Unicode paths and filenames.
- Git execution.
- PowerShell module availability.

Prefer modern runtime behavior where appropriate, but preserve CopyTerminal's documented execution guarantees.

Do not retain a second legacy execution implementation solely for backwards compatibility.

## Verification

Add focused runtime discovery tests.

Exercise actual modern PowerShell processes on Windows.

Verify:

- All execution modes report the expected interpreter version.
- Modern PowerShell expressions execute correctly.
- Live diagnostics accept valid modern syntax.
- Invalid source retains accurate diagnostic ranges.
- Native command arguments containing spaces, quotes and Unicode survive correctly.
- Native command exit codes remain accurate.
- Ordinary Git stderr warnings do not become false execution failures.
- Genuine PowerShell errors are reported.
- Output capture and test result detection remain correct.
- Cancellation and cumulative section timeouts remain reliable.
- Temporary script cleanup works.
- Multi-instance behavior remains independent.
- Controlled root switching still affects subsequent process tools.

Run the full regression suite.

Update affected Help documents, CLI prerequisites and plan/SystemPrompt.txt.

Verify the SystemPrompt character budget.

Notify the user of the new prerequisite and restart requirement.

## Out of scope

- Interactive popups.
- Bidirectional stdin handling.
- Automatic prompt recognition.
- Persistent shell sessions.
- ConPTY or terminal emulator dependencies.

## Implementation decisions and verification

- Installed and validated PowerShell 7.6.10 Core using the official MSI distribution.
- Runtime discovery is centralized in shell/runtime.js.
- Supported releases are stable PowerShell 7.6.x installations in standard Program Files locations.
- Successful runtime discovery is cached per process.
- There is no legacy fallback and no additional npm dependency.
- Shell, pwsh, exec, Git and live diagnostics share the selected executable.
- The existing temporary-script bootstrap, explicit UTF-8 BOM, structured diagnostics and process lifecycle are retained.
- Modern PowerShell ANSI-colored errors are preserved.
- Compatibility probes verified native quotes, empty arguments, Unicode, exit codes, errors and modern language syntax.
- Six nested Node test integration failures were traced to modern environment variable removal semantics.
- The test fixture now removes NODE_TEST_CONTEXT explicitly and verifies its absence before launching nested tests.
- No production environment variables were removed to accommodate the test harness.
- 14 runtime discovery tests passed.
- 16 modern execution and diagnostic tests passed.
- 77 existing execution and cancellation regression tests passed.
- 83 combined runtime and test result detection tests passed.
- All 1,085 tests passed after correcting the nested test fixture.
- Execution headers now include the active runtime version.
- Runtime path and version are available through application information.

## Limitations

- Discovery is limited to standard MSI installation locations and stable 7.6.x releases.
- Runtime validation uses a bounded synchronous version probe, which may briefly delay initial application operations.
- Existing runtime information is cached until application restart.
- Installed PowerShell modules are not guaranteed to be compatible with Windows PowerShell 5.1 modules.
- Interactive input is deliberately unchanged and remains out of scope until task 17B.
- Historical task documents retain their original implementation descriptions.

## Final acceptance

Completed on December 1, 2026.

- All 14 modified or newly introduced JavaScript files passed syntax validation.
- All 49 focused runtime, diagnostic and timeout tests passed.
- All 32 Electron workspace checks passed.
- The complete regression suite passed all 1,085 tests.
- Git diff validation passed.
- CopyTerminal was restarted with the migrated execution engine.
- Manual Shell execution reported PowerShell 7.6.10 Core.
- Manual Agent execution completed all six operations successfully.
- Both execution headers reported the correct PowerShell version.
- Modern null-coalescing and ternary expressions executed successfully.
- Embedded native command quotation marks were preserved.
- Unicode output was preserved.
- Actual live parser behavior passed automated PowerShell 7 tests.
- The updated SystemPrompt contains 7,935 physical characters and 7,837 normalized characters.
- The user was instructed to install the updated SystemPrompt.

Existing mock IPC warnings in the workspace test harness and Git line-ending warnings remain nonfatal.

## Commit

Suggested commit: Migrate execution and diagnostics to modern PowerShell