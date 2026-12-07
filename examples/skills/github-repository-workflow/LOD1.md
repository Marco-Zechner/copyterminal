# GitHub repository workflow

Use this skill when developing a Git-managed project that may be hosted on GitHub, preparing a local checkpoint, investigating repository identity or planning remote publication.

## Establish context

Verify the selected project root and inspect its Git status before modifying files.

The associated github-repository-info tool can summarize the current branch, commit and locally configured GitHub origin. It requires Git on PATH and performs no network operations.

Discover current executable capabilities with Agent Help. A skill reference or a validated tool definition does not establish approval.

If the associated tool is approved and available, retrieve its authoritative Help before use. Otherwise, use the built-in Git tool and appropriate local Git queries.

## Development workflow

- Inspect the actual source and relevant tests.
- Preserve unrelated working-tree changes.
- Make guarded, focused changes.
- Verify native command exit codes and test results.
- Review the intended diff before proposing a commit.
- Commit only with user authorization and stage explicit intended paths.
- Do not infer publication authorization from permission to create a local commit.

## Remote operations

Local origin configuration does not prove that the remote repository exists or is accessible.

Do not expose remote credentials, inspect authentication stores unnecessarily or embed tokens in Agent batches.

Remote publication, release creation and other external changes require their own appropriate user authorization.

Retrieve LOD0 for the complete workflow, example invocations and failure-handling guidance.