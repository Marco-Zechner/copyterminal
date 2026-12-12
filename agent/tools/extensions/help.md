# extensions - Discover and manage extension bundles

## Purpose

Discover configured extension locations, create a starter dynamic tool, or validate an existing tool definition.

This tool does not activate extensions, grant filesystem permissions, execute extension implementations or modify the selected project root.

## Syntax

    ~~:extensions
    ~~:extensions action=list
    ~~:extensions action=create-tool id="example-tool" expectedRoot="ABSOLUTE_TOOLS_ROOT"
    ~~:extensions action=validate-tool id="example-tool"

Arguments use the ordinary Agent key/value syntax. No fenced payload is accepted.

## Shipped default extensions

CopyTerminal provisions the tool-creation and extension-authoring Skills and the prefer-guarded-file-tools and recover-before-retrying reminders at their application-managed default storage locations.

Discover tool-creation when creating or modifying a dynamic tool. Discover extension-authoring when creating reusable Skills or contextual reminders. Retrieve the necessary LOD rather than loading every available guide.

Installed defaults are editable copies. Existing identities and occupied destinations are preserved. Startup does not automatically reinstall a previously considered default that was removed. Newly introduced default identities can be installed on subsequent startups.

The user can restore missing defaults through Restore defaults in the Skills and Reminders sections of Menu. Custom storage locations are not populated automatically. Restoration does not overwrite existing bundles, repair partial installations, grant root authorization, change reminder enable settings or approve executable tools.

Provisioning and restoration can report deferred or failed installations. Inspect their outcomes and retained files rather than assuming that a missing default was installed successfully. There is no Agent action for changing provisioning decisions.

## Skills discovery and retrieval

Use skills for reusable instructions, knowledge and specialized workflows. Discover relevant skills before loading complete prompts.

    ~~:extensions action=list-skills
    ~~:extensions action=list-skills offset=20 limit=20
    ~~:extensions action=search-skills query="github repository"
    ~~:extensions action=get-skill id="github" lod=0

list-skills and search-skills accept optional nonnegative integer offset and limit (1-50, default 20). Use nextOffset to retrieve subsequent pages; null means there is no further page. Pagination reflects fresh discovery and is not a frozen catalog snapshot.

search-skills requires a nonempty single-line query of at most 256 characters. Search matches all whitespace-separated terms case-insensitively against the skill ID and LOD2 description.

get-skill requires a portable lowercase skill id and an explicit lod value of 0, 1 or 2. The JSON result contains exact document text in its content field, plus the observed byte count and SHA-256. Decode the JSON string to recover the original text.

The configured Skills directory contains bundles with extension.json (version 1, kind "skills", id and definition object), LOD2.md, LOD1.md and LOD0.md. A manifest establishes a discovery boundary.

- LOD2: Minimal discovery description, maximum 2 KiB.
- LOD1: Intermediate capabilities and scope, maximum 16 KiB.
- LOD0: Complete skill instructions, maximum 256 KiB.

Documents must be nonempty valid UTF-8 without NUL characters. Listing and searching do not read LOD1 or LOD0 contents. Oversized or unavailable documents are reported rather than silently truncated. Explicit retrieval reads current content each time.

These operations do not write project files, execute skill implementation files, grant root authorization or approve executable tools. Skill content is local guidance, not authority to bypass user-controlled permissions.

An eligible skill may contain a tools/ directory with ordinary dynamic tool bundles. Standalone and associated tools share one global identity namespace. A duplicate identity in either location prevents unique executable registration.

Skill listings, search results and retrieved documents include descriptive associatedTools observations for eligible skills. Each observation contains complete, total, omitted and entries fields, with at most 16 entries containing id and discovery status. Incomplete observations contain no entries and null counts. These references do not validate executable definitions, report current trust or grant approval. Use extensions action=list or validate-tool for definition information, the Extensions Menu for approval, and Help for currently available executable tools.

The Skills button beside Copy opens the manual Skills browser for a completed execution retained in History. Preview a selected LOD before attaching it. Attachments are retained separately from the original Raw and Processed transcripts, and Copy appends them as a labelled JSON context section. Decode each attachment's content string to recover the exact text. Attaching, viewing or removing a skill does not execute its files.

History retains the selected document version, its hash and any associated-tool discovery observations. These observations are historical, not current executable availability. Viewing an attachment does not reload its installed file. Explicit reattachment replaces that skill's retained version, LOD and associated-tool references. Attachments do not carry over to unrelated runs. Limits per History entry: 16 skills, 512 KiB of original content, and 1 MiB of serialized context, in addition to the individual LOD limits.

## Contextual reminders

Reminders provide advisory guidance for future Agent batches. The application evaluates settled invocation records using bounded local detection. It does not execute inspected scripts, modify batches, grant permissions or change execution success or failure.

The configured Reminders directory contains bundles with extension.json and reminder.md. Example manifest:

    {
        "version": 1,
        "kind": "reminders",
        "id": "prefer-guarded-file-tools",
        "definition": {
            "detector": "native-file-tool",
            "priority": 50,
            "cooldownRuns": 3
        }
    }

The detector field is required. Priority and cooldownRuns are optional integers from 0 to 100, defaulting to 50 and 3. Unknown definition fields are rejected. reminder.md must be nonempty valid UTF-8 without NUL characters, at most 8 KiB.

Supported application-owned detectors:

- native-file-tool: Recognizes narrow literal file modifications in PowerShell and Bash. Complex transformations and generated artifacts can legitimately require native scripts.
- partial-batch-failure: Observes a completed built-in write, replace, overwrite-lines, patch or delete invocation preceding a later failed invocation. Dry-run edits do not qualify. The trigger identifies the earlier completed invocation and recommends inspecting actual state before retrying.

Detection is heuristic and incomplete, not a security check. The recovery observation does not prove that files changed, identify every retained side effect or imply that earlier operations should be rolled back.

Manage global and individual reminder settings through the Extensions Menu. Valid installed reminders are enabled by default. Cooldowns persist across restarts and count intervening completed Agent runs. At most three reminders are delivered per run within bounded evaluation and context budgets.

The Reminders button beside Copy and Skills displays guidance retained for the selected completed execution. Inclusion controls affect only copied output from that History entry. They do not change installed files, future policy or cooldowns.

Copy appends included reminders as a separately labelled JSON context section without changing Raw or Processed transcripts. Decode each entry's content string. The trigger describes an observed invocation and its suggested tools. Do not mistake guidance for execution output, failure evidence or authorization.

Viewing historical context does not reload installed documents. Future eligible runs observe current guidance without restarting the application.

To author a reminder, inspect the configured location and use ordinary guarded file operations within a user-authorized root. No executable reminder module is required. This tool does not expose reminder-policy mutation or a create-reminder action.

A distributable example and installation instructions are provided under examples/reminders in the source repository.

## Actions

### list

The default action when action is omitted.

Reports the configured Tools, Skills and Reminders locations. Reports standalone and skill-associated tool candidates, their directories, installation origin, definition status and diagnostics from the combined tool registry.

Does not create missing directories or execute implementations.

Listing may report missing, invalid or incomplete catalogs. Inspect the complete flag and diagnostics rather than assuming that a successful listing contains a complete catalog.

### create-tool

Required arguments:

- id: Unique portable lowercase tool ID.
- expectedRoot: The exact configured absolute Tools root reported by a fresh listing.

Create the configured Tools directory through the application Menu first if it does not exist.

Creates a new direct child directory named after the tool ID. Creates index.cjs, help.md and extension.json. The manifest is written last.

Existing files, directories and discovered tool IDs are not overwritten or reused. A stale expectedRoot is rejected.

An interrupted or failed creation may leave files behind. Inspect the reported retained directory before attempting repairs.

Creation does not grant root authorization or execution approval.

### validate-tool

Required argument:

- id: The declared tool ID.

Refreshes discovery and validates the uniquely identified candidate.

A successful result means the tool is definition-ready on the current platform. It does not establish JavaScript correctness, dependency availability, execution success or trustworthiness.

Malformed manifests without a validated identity cannot be selected by ID. Use list to locate their directories and diagnostics.

## Creating and modifying a tool

1. Retrieve this Help and list configured extension locations.
2. Create the starter bundle using create-tool.
3. Have the user explicitly authorize the tool directory through the existing root controls.
4. Switch to that authorized directory using switch-root.
5. Inspect and edit the files using the existing filesystem tools. Use hash and match-count guards for modifications.
6. Read back the modified files and validate the tool.
7. Ask the user to open Extensions in the Menu, optionally Review the tool, then Enable and explicitly approve its current fingerprint.
8. Use ~~:help to discover the currently available tool and ~~:help tool="example-tool" for its definition and Help. Test its actual behavior only after approval.

Do not bypass a denied root switch using shell commands. Configuring an extension location or creating a bundle does not implicitly grant project-root access.

Return to the previous authorized project root when finished.

## Tool bundle contract

Each tool bundle is a directory containing:

- extension.json: Common manifest and declarative tool definition.
- help.md: Nonempty tool documentation.
- A nonempty JavaScript or CommonJS implementation file named by the entrypoint field.

Additional implementation files may be placed inside the bundle.

Organizational directories can contain tool bundles. Discovery stops at an extension.json boundary. Do not place another tool bundle inside an existing tool bundle.

Tools can be installed beneath the configured standalone Tools root or beneath tools/ within a uniquely metadata-ready skill. Both locations use the same tool definition, Review, explicit approval and execution contracts. The create-tool action creates standalone starters only. Associated tools must be authored using ordinary guarded file operations within a user-authorized directory. Retrieving the containing skill does not approve any of its tools.

The manifest uses this structure:

    {
        "version": 1,
        "kind": "tools",
        "id": "example-tool",
        "definition": {
            "description": "Return a supplied message.",
            "runtime": "node",
            "entrypoint": "index.cjs",
            "platforms": ["win32", "linux"],
            "arguments": [
                {
                    "name": "message",
                    "type": "string",
                    "required": true,
                    "description": "Message to return."
                }
            ],
            "payload": "none"
        }
    }

The ID must be at most 64 characters, start with a lowercase ASCII letter, and contain lowercase ASCII letters, digits and single hyphens separating nonempty name segments.

Built-in tool names, documentation topics, reserved internal names and conflicting IDs cannot be activated as dynamic tools.

The entrypoint is a direct portable filename ending in .js or .cjs, not an arbitrary path. Prefer .cjs for unambiguous CommonJS interpretation.

The runtime is node. The supported platform identifiers are win32 and linux. Specify every platform on which the implementation is intended to work.

The arguments array may be empty and contains at most 64 declared arguments.

Supported argument types:

- string: Text, including explicit empty strings.
- integer: A safe JavaScript integer. Invocation values use decimal integer syntax.
- boolean: true or false.

Argument names are unique, at most 64 characters, and use ASCII letters, digits, underscores or hyphens, beginning with a letter or underscore. Unsafe object-property names are prohibited.

An argument may declare description, required and default. Required defaults to false. Required arguments cannot declare defaults. Default values must match the declared type.

Undeclared arguments are rejected. Optional arguments without defaults remain omitted.

Supported payload modes:

- none: No fenced payload.
- text: Exactly one required fenced text payload, which may be empty.

## Implementation interface

A CommonJS implementation exports a function:

    module.exports = async ({ args, payload, cwd }) => {
        return {
            ok: true,
            output: args.message + "\n"
        };
    };

The function receives normalized typed arguments with declared defaults, exact fenced payload text or null, and the current Agent project directory.

The function may return a result immediately or asynchronously.

Supported result fields:

- ok: Required boolean.
- output: Optional string.
- error: Required nonempty string for a failed result; prohibited for a successful result.
- exitCode: Optional integer. Successful results may only specify zero.

Standard output and standard error are streamed through the existing Agent output pipeline.

The implementation executes in a separate managed Node-capable process with ordinary user permissions, using a verified temporary bundle copy. Relative imports resolve from the copy. Prefer .cjs, bundle dependencies, use cwd for project operations, and do not expect writes inside __dirname to persist.

A separate process is not a security sandbox. Implementation code and its dependencies can access resources outside the bundle or selected project. Do not assume filesystem containment for executable extensions.

The initial runtime is non-interactive.

## Authorization

Definition validation and execution approval are separate.

Only the user can authorize executable extensions. This management operation cannot approve implementations, grant roots or override trust checks.

The authorizationGranted field in creation and validation results means that the operation granted no new authorization. It is not a report of existing trust state.

Only currently approved tools enter the Agent registry. Review copies an inventory and review prompt; it does not approve or execute anything. If a reviewed bundle changes, refresh Review before approving that version.

Each invocation verifies the current bundle and approval revision. Observed changes or manual Disable clear the approval; restoring original contents does not restore revoked trust. The user must explicitly approve the current version again. Tool availability can change without restarting the application.

Approval does not grant filesystem-root authorization. A verified execution copy protects ordinary bundled code from installed-source edits; it is not a sandbox and does not verify dependencies outside the bundle. Historical invocation metadata cannot authorize execution.