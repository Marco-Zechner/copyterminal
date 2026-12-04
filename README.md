# CopyTerminal

CopyTerminal is a desktop workspace for native shell commands, structured Agent batches and in-memory Hotfix operations.

## Platforms and requirements

| Requirement | Windows | Linux |
|---|---|---|
| Native interpreter | PowerShell 7.6 LTS (pwsh.exe) | Bash |
| Workspace label | Shell | Bash |
| Multiline Agent script tool | pwsh | bash |
| Inline execution | PowerShell | Bash |
| Git and ripgrep | Installed separately | Installed separately |

Both platforms require Node.js, npm and the Electron desktop dependencies. Development and regression testing use Node.js 22.

Windows requires the official PowerShell 7.6 installation. Linux requires an executable native Bash installation at /usr/bin/bash or /bin/bash and a working graphical desktop environment.

Git and ripgrep must be available to the application. Ripgrep discovery uses absolute PATH entries.

macOS and other operating systems are outside the current support scope.

## Development installation

From a checkout of this repository:

```sh
npm install
npm start
```

Install dependencies separately on each operating system. Do not reuse Windows node_modules under Linux or vice versa.

On Linux, use a regular user account with the normal Chromium sandbox enabled. Do not launch Electron with elevated privileges or disable sandboxing as a routine installation workaround.

## CLI launcher

The package exposes the copycli command. After installing dependencies, optionally link the package into your npm command environment:

```sh
npm link
```

The configured npm installation prefix must be writable and its command directory must be on PATH.

Run copycli from the directory you want to open as the application's initial working root.

Alternatively, run copycli.js using Node and the full path to the launcher. This does not require globally linking the package.

The launcher starts an independent Electron instance and prints its process ID and log location. A successful process launch does not guarantee that desktop initialization completed successfully.

## Native execution

The Windows application does not automatically invoke WSL. The Linux application executes native Linux commands.

The Agent parser recognizes both pwsh and bash on either platform. An unavailable script tool remains editable and receives an advisory warning. Attempting to execute it produces a normal structured tool failure governed by the section error policy.

Each invocation runs in its own process. Variables, functions and changed working directories do not persist to subsequent tools.

Use the dedicated rg tool for normal filesystem searches. The exec restriction against direct ripgrep invocation is a workflow safeguard, not a security sandbox. Explicit native script tools can use ripgrep for intentional stdin searches and advanced options.

Bash execution retains ordinary Bash semantics. The application does not implicitly enable errexit, nounset or pipefail. Check important exit codes explicitly.

## Interaction and cancellation

Auto supports line-oriented stdin interaction. Non-interactive closes stdin immediately. The interaction popup is not a real TTY.

Stop, section deadlines and Skip cancel managed execution. Linux uses managed process groups to target ordinary descendants. Deliberately detached descendants can escape the group, and termination cannot guarantee cleanup of every descendant after its group leader has exited.

Stopping an execution does not roll back filesystem changes.

## Files and permissions

Agent file tools enforce their root and traversal restrictions. Shell commands and native process tools execute with the user's permissions and are not filesystem-sandboxed.

Root-switching permissions are managed independently of the selected startup root.

Native file clipboard transfer requires compatible operating-system clipboard formats and receiving applications. WSLg-to-Windows file transfer is not guaranteed. Native Linux desktop clipboard interoperability remains subject to desktop acceptance testing.

## Diagnostics

Windows live shell diagnostics use PowerShell syntax analysis. Linux uses non-executing Bash syntax checks, with approximate line-based diagnostic ranges.

Live diagnostics do not execute the script or establish that a command will succeed.

Linux History detects actual output headings but does not predict Bash loop sections from script source.

## Tests

```sh
npm test
```

Platform-specific tests run on the appropriate operating system. Electron browser tests require a usable graphical environment.

WSL provides a Linux development and regression environment, but does not replace native Linux desktop acceptance.

## Agent instructions

The built-in Help is authoritative for Agent tool syntax.

Use plan/SystemPrompt.txt when configuring a CopyTerminal coding agent. Keep that prompt synchronized with tool and protocol changes.