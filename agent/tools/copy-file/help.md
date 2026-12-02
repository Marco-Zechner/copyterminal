# copy-file - Register a file for clipboard transfer

## Purpose

Make an existing file available for explicit native clipboard transfer using the Copy file button.

## Syntax

    ~~:copy-file path="artifacts/screenshots.zip"

## Arguments

- `path`: Required existing regular file within the current execution root. Relative paths resolve against that root.

No payload fence or additional arguments are required.

## Behavior

Registers an existing file for explicit clipboard transfer through the CopyTerminal application.

Registration calculates a SHA-256 hash of the complete file using asynchronous, bounded-size reads. Binary files, ZIP archives, images and ordinary text files are supported.

Registration does not create an archive, modify the file, change the clipboard or upload anything.

Create archives using existing PowerShell tools before registering them.

Successful registrations are delivered through the execution result infrastructure independently of textual output limits.

The application must provide a file-registration consumer. Unsupported execution environments report an error rather than silently discarding the registration.

## Safeguards

Paths outside the execution root, symbolic links, junctions, Windows alternate data streams, directories and missing files are rejected.

File identity and contents are checked during registration. Cancellation and section deadlines are observed at checkpoints.

A registered reference is not an immutable copy of the file. The application must revalidate it before copying.

A file can still change after clipboard validation and before a receiving application opens it.

No automatic file deletion or cleanup is performed.