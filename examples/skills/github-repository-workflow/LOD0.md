# GitHub repository workflow

## Purpose

This skill provides a reusable workflow for working with Git-managed projects that may use GitHub for collaboration.

It combines procedural instructions with one optional read-only dynamic tool, github-repository-info.

The skill is informational. It does not grant filesystem access, executable approval, GitHub authentication or permission to publish changes.

## 1. Establish the current project

Use the actual project root reported by CopyTerminal.

Verify that root before dependent operations. Inspect Git status and recent commits using the existing built-in Git tool.

Do not assume that the repository is clean, that the selected branch is main, or that a previous commit includes all current modifications.

An approved github-repository-info invocation can provide a compact summary of local repository identity.

## 2. Discover the associated tool

Skill discovery and retrieval may include associated-tool references.

These references describe discovery observations only. They are not current executable capabilities.

Use the current Agent Help listing to discover approved and available tools:

    ~~:help

If github-repository-info is present, retrieve its authoritative Help:

    ~~:help tool="github-repository-info"

If it is not present, do not attempt to invoke it as though it were available.

The user may inspect its implementation, optionally request Review in the Extensions Menu, and explicitly approve the current fingerprint.

Only the user controls this approval. A skill cannot approve its associated tools.

## 3. Retrieve local repository context

After confirming current availability through Help, use:

    ~~:github-repository-info

The result contains the current branch, detached state, commit identity and recognized GitHub repository identity.

A null commit may represent an unborn branch. A null branch with detached=true represents a detached HEAD.

An origin marked missing means that no local origin URL was found. An origin marked other means that the configured URL was not recognized as a conventional GitHub origin.

Do not interpret these fields as proof of remote connectivity, authentication, synchronization or publication status.

The tool does not contact GitHub. It does not return the raw remote URL.

## 4. Implement changes

Inspect the project's actual implementation, configuration and relevant tests.

Prefer CopyTerminal's dedicated guarded file tools for ordinary source changes. Native scripts remain appropriate for complex transformations and build or test workflows.

Keep unrelated modifications intact. Do not automatically reset, clean or restore a repository merely to simplify development.

After each coherent implementation stage, verify syntax, run relevant regression tests and inspect the resulting diff.

Do not claim that skipped tests passed. Preserve actual native exit codes.

## 5. Prepare a local checkpoint

Before an authorized commit:

1. Verify the current repository and branch.
2. Inspect existing staged and unstaged changes.
3. Identify the exact paths belonging to the intended checkpoint.
4. Review the diff and relevant test evidence.
5. Stage only those intended paths.
6. Verify the staged diff and whitespace.
7. Create the local commit only with appropriate user authorization.
8. Verify the resulting commit identity and remaining working-tree status.

Do not include unrelated files or secrets.

A successful local commit does not imply that anything has been uploaded to GitHub.

## 6. Remote publication

GitHub publication is outside the associated tool's capabilities.

When asked to push, create a release or change a remote repository, establish the exact intended operation, destination and applicable authorization.

Use current authoritative documentation for external tools or APIs when necessary.

Do not retrieve or print authentication tokens merely to determine whether authentication works.

Do not treat permission to create a local commit as permission to push, rewrite remote history or publish a release.

## 7. Failure recovery

If the associated tool is unavailable, inspect current Help and extension diagnostics. Use built-in Git operations when appropriate.

If a previously approved implementation changes, the user must approve its current version again. Restoring old bytes does not automatically restore revoked approval.

If a command or test fails, inspect the specific failure and retained effects before continuing. Do not blindly repeat writes.

## 8. Example application

A user requests a verified checkpoint for recent changes.

The Agent discovers this skill, retrieves the required guidance, checks current executable Help, optionally uses github-repository-info, inspects Git status and relevant source, runs appropriate tests and prepares an explicit commit scope.

Only after authorization and successful verification does it create a local commit.

The final report distinguishes implementation, testing, local commit creation and remote publication.

## Limitations

This example depends on the installed Git executable and a normal local Git execution environment.

It deliberately does not implement GitHub API access, release publication or credential management.

The dynamic runtime is not a security sandbox. Review and approve the associated implementation independently of this skill.