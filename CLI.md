# CopyTerminal CLI

CopyTerminal can be launched from any directory using the global `copycli` command.

## Installation

Run once from the CopyTerminal project directory:

```powershell
npm link
```

This registers `copycli` in the global npm command directory.

## Usage

Open PowerShell in the directory you want to use as the CopyTerminal root:

```powershell
cd C:\DevProjects\MyProject
copycli
```

CopyTerminal starts with `C:\DevProjects\MyProject` as its root.

The command launches a detached Electron process, so the PowerShell window can be closed independently.

## Normal development startup

```powershell
npm start
```

This restores the last saved root instead of using the CopyTerminal installation directory.

On the first launch, the user's home directory is used.

## Persistence

- Selecting a folder with Browse saves it immediately.
- Manually changing the root and running Shell or Agent saves it.
- A CLI startup directory overrides the saved root for that launch.
- Launching and executing commands with `copycli` does not overwrite the saved root unless the user explicitly changes the selected directory.
- An unavailable saved root is not automatically overwritten by the fallback directory.
- Root settings are stored in Electron's user-data directory, independently of the project repository.

## Uninstalling the global command

Run from any directory:

```powershell
npm unlink --global copyterminal
```