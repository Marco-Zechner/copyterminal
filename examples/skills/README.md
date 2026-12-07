# Example CopyTerminal skills

These examples demonstrate the Skills and dynamic-tool contracts without requiring credentials or machine-specific configuration.

They are source examples, not automatically installed or approved extensions.

## GitHub repository workflow

The github-repository-workflow skill contains three levels of procedural guidance and an associated executable tool, github-repository-info.

The tool reads local Git repository context without contacting GitHub.

### Installation

1. Open Extensions in the CopyTerminal Menu.
2. Identify the configured Skills directory.
3. Create that directory through the Menu if it is missing.
4. Copy the complete github-repository-workflow directory into the configured Skills directory.
5. Do not overwrite an existing installation with the same identity.
6. Refresh the Extensions Menu.

The skill should appear in Skills, and its associated tool should appear in the shared Tools list as an untrusted candidate.

Changing extension storage locations is not necessary.

### Retrieve the skill

Use the ordinary Agent protocol with the extensions tool:

    ~~:extensions action=search-skills query="github"
    ~~:extensions action=get-skill id="github-repository-workflow" lod=1

The returned associatedTools metadata is descriptive discovery information.

Alternatively, use the Skills browser to preview and attach a selected document to a completed execution.

### Review and approve the tool

Review the complete tool implementation and its documentation before deciding whether to approve it.

The optional Review action in the Extensions Menu generates a structured review prompt. It does not itself execute or approve the tool.

Only explicitly enable the tool if you accept its implementation and ordinary user-level permissions.

### Execute

Select a project directory inside a Git working tree.

Discover current approved tools through Agent Help:

    ~~:help

Retrieve the associated tool's authoritative Help:

    ~~:help tool="github-repository-info"

After verifying availability, invoke:

    ~~:github-repository-info

The result describes the local branch, current commit and recognized GitHub origin. It is not a remote GitHub API response.

### Verify version invalidation

For an optional manual acceptance exercise, modify the installed tool's Help or implementation using guarded file operations within a user-authorized directory.

Refresh the Extensions Menu and verify that the previous executable approval is cleared.

Restoring the original contents must not silently restore revoked approval. Fresh explicit approval is required.

Do not modify a different existing installation merely to perform this exercise.

### Removal

Disable the associated tool if it was approved, then remove only the example installation you explicitly installed.

Refresh discovery.

The repository's example source remains independent of the installed copy.

## Security and dependencies

The example uses the installed Git executable. It does not bundle Git or fingerprint that external dependency.

No network access, GitHub credentials or authentication tokens are required.

Dynamic tool workers execute with ordinary user permissions. A separate worker and bundle fingerprint are not a security sandbox.