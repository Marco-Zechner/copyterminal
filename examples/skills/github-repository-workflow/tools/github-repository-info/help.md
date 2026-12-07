# github-repository-info

Inspect local Git repository context and identify a conventional GitHub origin.

## Syntax

    ~~:github-repository-info

No arguments or fenced payload are accepted.

## Result

Returns a JSON document containing:

- branch: Current branch name, or null for a detached HEAD.
- detached: Whether HEAD is detached.
- commit: Full current commit identity, or null for an unborn branch.
- origin.kind: github, other or missing.
- origin.repository: GitHub owner/repository identity when recognized, otherwise null.

Example result:

    {
      "branch": "main",
      "detached": false,
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "origin": {
        "kind": "github",
        "repository": "example/project"
      }
    }

## Requirements

Git must be available on PATH. The selected project directory must be inside an ordinary Git working tree.

Supported platforms: Windows and Linux.

Recognized origins include conventional GitHub HTTPS URLs, git@github.com SSH addresses and ssh://git@github.com URLs.

GitHub Enterprise hosts, aliases and other remote URL formats are not recognized by this example.

## Behavior and limitations

The tool performs bounded local Git queries. It does not fetch, push, create commits, modify remotes, access the GitHub API or inspect authentication stores.

Raw remote URLs and Git error output are not returned, because they may contain sensitive information.

The result describes local configuration only. It does not establish that a remote repository exists, is accessible or is synchronized with the current branch.

The installed Git executable is an external dependency, not part of this tool's bundle fingerprint.

This tool requires ordinary user-controlled dynamic-tool approval. Retrieving the containing skill does not approve it.