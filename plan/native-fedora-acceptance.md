# Native Fedora desktop acceptance

Status: Pending.
Prepared: 2026-12-12.

This checklist consolidates remaining native Linux desktop acceptance for Tasks 23, 24, 25, 26 and 27. It is not a new feature specification.

## Verified baseline

Implementation commit 8886d30cf842442006505e7c867dcf6187bd7373 passed the complete 2,572-test repository regression on both Windows and WSL Linux:

- Windows: 2,508 passed, 64 skipped.
- WSL Linux: 2,460 passed, 112 skipped.
- Both platforms: zero failures or cancellations and 121 passing Electron workspace scenarios.

Native Windows core extension workflows and Tree line-count acceptance also passed. Subsequent documentation commits did not change production runtime code.

WSL regression is not equivalent to native Fedora desktop acceptance.

## 1. Environment and installation

Extract the acceptance source archive into a new directory on a native Linux filesystem. Do not overwrite an existing working installation.

Follow the repository README and CLI installation requirements. Install dependencies locally; do not copy Windows node_modules.

Record:

- Exact source archive filename and SHA-256.
- Fedora version and desktop environment.
- Wayland or X11 session.
- Node.js, npm, Bash, Git and ripgrep versions.
- Installed Electron and direct dependency versions.
- CopyTerminal application version.

The acceptance source does not contain a tracked dependency lockfile. Record resolved dependency versions instead of assuming they match the development environment.

Do not run Electron as root or disable Chromium sandboxing to bypass startup problems.

The copycli launcher must retain executable permissions. Check them after ZIP extraction and restore the executable bit if the extraction utility did not preserve it.

## 2. Startup and workspace isolation

- [ ] Start CopyTerminal successfully as an ordinary desktop user.
- [ ] Verify the Bash workspace label, runtime metadata and platform-specific tool availability.
- [ ] Verify the CLI launcher starts in the intended directory.
- [ ] Launch two independent workspaces in different disposable project directories.
- [ ] Confirm input, output, History, execution and active roots remain independent.
- [ ] Confirm shared application settings remain usable.
- [ ] Confirm normal application shutdown and relaunch.

Use a separate disposable project for all file modification, cancellation and extension acceptance tests.

## 3. Native Shell and Agent execution

- [ ] Execute ordinary Bash commands with Unicode stdout and stderr.
- [ ] Verify successful and nonzero exit codes.
- [ ] Verify that separate Agent bash invocations do not share shell variables.
- [ ] Exercise built-in Git, rg, search, tree, read and write.
- [ ] Confirm a pwsh invocation produces an unsupported-platform failure.
- [ ] Confirm section error policies handle that failure correctly.
- [ ] Verify Raw, Tools and Grid render and preserve Bash source.
- [ ] Verify Bash syntax highlighting and non-executing diagnostics.
- [ ] Confirm wrong-mode warnings do not prevent ordinary valid Bash input.
- [ ] Verify History restores the appropriate source and output.

Consult current Help before constructing Agent batches. Verify the actual disposable project root before dependent operations.

## 4. Interaction, execution control and recovery

- [ ] Run an interactive Bash read operation using the Auto input policy.
- [ ] Submit a harmless test value and verify recorded output.
- [ ] Verify EOF and Non-interactive input behavior.
- [ ] Stop a managed sleeping process and confirm the execution settles.
- [ ] Verify a subsequent execution succeeds.
- [ ] Exercise section deadlines and the documented pause/resume behavior.
- [ ] Exercise supported tool and section skip operations through the monitor.
- [ ] Confirm History and execution status reflect the actual outcome.
- [ ] Close a separate test instance during an ordinary managed process and verify cleanup.

Use only disposable test processes. Do not terminate unrelated processes or test intentionally detached descendants as though their cleanup were guaranteed.

## 5. Root authorization and filesystem safety

- [ ] Verify the selected project root.
- [ ] Verify an unauthorized Agent root switch is rejected.
- [ ] Verify an explicitly authorized disposable destination can be selected.
- [ ] Verify History restoration does not silently authorize or switch roots.
- [ ] Exercise a guarded file replacement using the inspected hash.
- [ ] Confirm a stale hash fails without changing file contents.
- [ ] Confirm symlinks are not followed by dedicated file tools or Tree counting.
- [ ] Verify case-sensitive Linux filenames remain distinct.

Root authorization constrains dedicated tools. It is not a sandbox for Bash or other executable code.

## 6. Tree line counts

Create disposable fixtures using the dedicated write tool where practical.

- [ ] Compare Tree and read counts for ordinary UTF-8 text.
- [ ] Verify empty files report zero lines.
- [ ] Verify a final newline does not add another logical line.
- [ ] Verify a binary file retains its entry with an unavailable line count.
- [ ] Verify regex, depth, entry limits and ignore filtering remain effective.
- [ ] Verify a direct file selection reports the same count as a directory listing.

The existing automated tests cover mixed endings, BOM-marked UTF-16, malformed encodings, resource budgets, ordinary file changes, symlinks and cancellation. Do not treat this shorter native smoke test as a substitute for those regressions.

## 7. File registration, clipboard and native reveal

Use current copy-file Help and a disposable non-sensitive artifact.

- [ ] Register a file through an Agent execution.
- [ ] Confirm Copy file and Show file become available after completion.
- [ ] Confirm ordinary Copy still copies text.
- [ ] Copy the registered file and test pasting into the native file manager.
- [ ] Use Show file and verify the expected containing directory opens.
- [ ] Verify file selection if supported by that desktop environment.
- [ ] Drag the registered file into the intended ChatGPT client.
- [ ] Separately test direct clipboard pasting into the receiving client.
- [ ] Load the historical registration and verify file operations remain available.
- [ ] Modify the registered disposable artifact and verify the old reference is rejected.

Record clipboard transfer, file manager reveal and receiving-client upload as separate outcomes.

Previous native Fedora reports indicated that file clipboard copying worked but ChatGPT pasting failed under Wayland. The cause was not established. Successful drag-and-drop is a valid alternative; it does not prove direct clipboard interoperability.

## 8. Hotfix and Guide Prompt

- [ ] Use a harmless Hotfix operation to edit the in-memory Agent document.
- [ ] Confirm the corrected Agent document is not automatically executed.
- [ ] Confirm Hotfix does not modify project files.
- [ ] Copy Guide Prompt using the toolbar button beside Find.
- [ ] Paste into a text editor and verify Linux and Bash capability metadata.
- [ ] Confirm the guide describes extensions, Skills, reminders and authoritative Help.
- [ ] Confirm existing input, output, root, Find state and History remain unchanged.
- [ ] Click Guide Prompt during a disposable running command and verify the command continues and settles correctly.
- [ ] Verify clipboard feedback does not incorrectly replace or misrepresent the final execution outcome.

The persistent SystemPrompt is separate from the detailed guide. The committed SystemPrompt has 7,971 LF-normalized characters and remains within its 8,000-character limit.

## 9. Extensions and contextual guidance

Install the distributed examples into the actual configured extension directories. Do not overwrite existing user bundles or automatically grant executable trust.

- [ ] Verify Tools, Skills and Reminders roots can be inspected through Menu.
- [ ] Install the GitHub workflow skill and guarded-file-tool reminder.
- [ ] Verify live discovery without restarting.
- [ ] Discover and retrieve the skill at LOD2, LOD1 and LOD0.
- [ ] Confirm its unapproved associated tool is not executable.
- [ ] Generate the security Review and inspect the actual bundle.
- [ ] Explicitly approve the reviewed tool and execute it in a disposable Git repository.
- [ ] Compare branch and commit information against built-in Git results.
- [ ] Generate the trusted improvement Review.
- [ ] Modify the installed tool's Help and observe approval invalidation.
- [ ] Restore exact original bytes and confirm approval remains revoked.
- [ ] Explicitly reapprove and verify execution again.
- [ ] Attach LOD1 to a completed output using the Skills browser.
- [ ] Verify copied skill context remains separate from the execution transcript.
- [ ] Enable the installed reminder and deliberately exercise its literal Bash file-write detector.
- [ ] Verify the completed execution retains the reminder without changing its outcome.
- [ ] Exclude and reinclude the reminder through the viewer.
- [ ] Verify the resulting copied context changes while Raw and Processed output remain unchanged.
- [ ] Verify historical guidance remains available independently of later runs.

Use the actual current Help and shipped example documentation. The reminder detector is intentionally narrow; a missed detection is not by itself proof of a security issue.

## 10. Acceptance report

For every failed or unavailable check, record the exact observed result, relevant execution output and environment information.

Distinguish:

- Passed native desktop behavior.
- Failed native desktop behavior.
- Not tested or unavailable checks.
- Automated-only coverage.
- Receiving-client interoperability limitations.

Do not include credentials, authentication tokens or unrelated personal files in acceptance logs.

Do not mark Tasks 23, 25 or native Linux acceptance of Tasks 24, 26 and 27 complete without evidence. Remove disposable fixtures using appropriately guarded operations.

No version increment, release tag, push or publication is authorized by this checklist.