# Extension infrastructure

Development contract for Tasks 24 and 28. Explicitly approved standalone and skill-associated dynamic tools are supported by the Agent. Skills support progressive retrieval and manual context attachments. Contextual reminders use bounded application-owned detectors and separately retained advisory guidance.

## Shipped default extensions

- tool-creation: A Skill for creating, validating, reviewing and testing dynamic tools.
- extension-authoring: A Skill for authoring Skills and contextual reminders.
- prefer-guarded-file-tools: Advisory guidance for narrow native file modifications.
- recover-before-retrying: Advisory guidance following a completed dedicated edit and later failed invocation.

Startup provisions missing, not previously considered defaults at application-managed storage locations. Installed bundles are editable copies; the GitHub workflow example remains opt-in.

Provisioning decisions are stored in default-extensions.json. Existing identities (including nested installations) and occupied destinations are preserved. Previously considered defaults are not automatically reinstalled after deletion. New default identities can be installed on later startups. Custom roots are not populated automatically.

Restore defaults in Menu installs missing bundles for the selected default Skills or Reminders location without overwriting existing files, changing reminder policy or granting permissions. Invalid catalogs, overlapping roots and occupied destinations may prevent restoration. An interrupted installation may retain a partial directory; inspect it before repairing. Configuration locks coordinate cooperating instances but do not provide an atomic transaction against external filesystem changes.

## Contextual reminders

A reminder bundle contains extension.json and reminder.md. Its manifest uses version 1, kind "reminders", a unique portable lowercase ID, and a declarative definition containing detector, optional priority and optional cooldownRuns.

Supported detectors are native-file-tool and partial-batch-failure. Priority defaults to 50 and cooldownRuns defaults to 3; both are integers from 0 to 100. Unknown fields and detectors are rejected. Guidance must be nonempty valid UTF-8 without NUL characters, at most 8 KiB. No executable reminder implementation is loaded.

The native-file-tool detector recognizes narrow literal file writes, appends and substitutions in native PowerShell and Bash invocations. Bash syntax analysis uses sh-syntax; PowerShell syntax analysis uses its native AST parser in a bounded non-interactive subprocess. Inspected scripts are never executed by the detector. Computed paths, complex scripts and conventional generated artifact locations are deliberately excluded. These heuristics are neither comprehensive nor security enforcement.

The partial-batch-failure detector observes a successful built-in write, replace, overwrite-lines, patch or delete invocation preceding a failed invocation. Dry runs are excluded. The observation establishes invocation ordering, not a filesystem diff or proof of retained modifications. The shipped recovery reminder has priority 80 and a cooldown of two intervening completed Agent runs.

Evaluation follows actual Agent tool settlement, outside section deadlines. It inspects at most 4,096 invocation records, eight native candidates and eight guidance retrievals, with a six-second cooperative evaluation deadline. Native source is limited to 32 KiB per candidate. Matching guidance is ordered by descending priority and then ID. A detector observation is reused within the run. At most three reminders and 16 KiB of serialized entries are delivered; the final contextual attachment is limited to 20 KiB. Errors and cancellation suppress advisory results without changing settled execution outcomes.

The Extensions Menu provides persistent global and individual enable settings. Installed valid reminders are enabled by default. Policy is stored separately in reminder-policy.json using configuration locks. Cooldowns count completed Agent runs across application instances sharing the same application data. Individual enable settings follow the reminder ID; cooldowns distinguish installation roots. Policy claims are rechecked under the lock before delivery. A cancelled advisory evaluation may still have advanced the run counter after its tools settled.

Raw and Processed transcripts remain unchanged. The Reminders button appears for a completed execution containing retained guidance. It displays the triggering invocation, reason, suggested tools, exact guidance and relevant metadata. Copy appends a separately labelled JSON contextual-reminders section after the transcript and any manually attached skill context. Decode the content strings to recover the original guidance.

The viewer supports reversible per-reminder inclusion in copied output. This selection belongs to the History entry; it does not modify the original observation, installed guidance, persistent policy or cooldown. Viewing or copying historical guidance never reruns detection or reloads its installed document. History follows the application's existing retention lifecycle.

Reminders require no executable approval because their detector implementations are application-owned. Local guidance can still contain untrusted instructions. It is descriptive context, not execution output, proof of safety or permission to bypass user-controlled authorization.

See examples/reminders/README.md for triggering and manual acceptance instructions for the guarded-file reminder, which also serves as a shipped default resource.

The 24E.5c implementation checkpoint passed 510 of 515 extension tests on Windows and 513 of 515 on WSL Linux, with only platform-specific skips, and 120 Electron workspace scenarios on each platform. Native desktop acceptance and complete repository regression remain separate checkpoints.

## Storage

Tools, skills and reminders have independently configurable storage roots. The defaults are under the shared application data directory, in extensions/tools, extensions/skills and extensions/reminders.

Changing a configured directory does not move or delete files. A missing configured directory does not silently select another location.

## Discovery

An extension is a directory containing extension.json. The configured storage root is a container for extensions, not an extension itself.

Organizational subdirectories are searched recursively. Discovery stops descending at an extension boundary, including boundaries with invalid manifests. Symbolic links and junctions are not traversed.

An incomplete scan publishes no candidates.

## Common manifest

    {
        "version": 1,
        "kind": "tools",
        "id": "example",
        "definition": {}
    }

All four fields are required. Unknown top-level fields are rejected.

- version: exactly 1.
- kind: tools, skills or reminders, matching the storage root.
- id: 1 to 64 lowercase ASCII characters, starting with a letter, using letters, digits and single separating hyphens.
- definition: JSON object containing type-specific metadata. Its type-specific contract is defined separately.

Identity is independent of the organizational directory name. Collision resolution is a separate catalog responsibility.

Manifest content is limited to 65536 bytes of valid UTF-8. Definitions have bounded nesting and value counts. Unsafe object keys and non-finite numeric values are rejected.

## Required documents

Use the following exact filenames for portable extensions:

- Tools: help.md.
- Skills: LOD2.md, LOD1.md and LOD0.md.
- Reminders: reminder.md.

At this stage, required documents must be nonempty regular files. Common metadata validation checks their presence and file type without reading their content.

Document retrieval must independently validate the requested file, encoding, size and current extension identity.

## Validation stages

Discovery returns directory candidates. Common metadata validation returns metadata-ready or invalid.

Metadata-ready only means that the common manifest and required document presence checks passed. It does not imply a valid executable definition, unique identifier, platform availability, authorization, trust or activation.

Common metadata validation treats the definition object as data. Discovery and common metadata validation never load implementation modules or execute extension code.

Further type-specific validation, collision handling, trust decisions and execution snapshots are required before an extension becomes available.

Filesystem identity checks detect ordinary changes during manifest reading, but do not constitute a filesystem security sandbox or an atomic snapshot of the entire extension directory.

## Extension catalogs and identities

The catalog combines discovery and common metadata validation for a configured root.

Validated identities use the form kind:id, for example tools:github-release. Organizational directory names do not participate in the declared identity.

Identity namespaces are separate for tools, skills and reminders.

Multiple metadata-ready candidates with the same identity are all marked as conflicting. Discovery order must not select a winner.

Tool IDs matching built-in tools or documentation topics are reserved. Reserved names are derived from the authoritative built-in registry, not a separately maintained list.

Catalog entries have one of four states:

- metadata-ready: common metadata passed and no known collision or reserved-name conflict exists.
- invalid: common metadata validation failed.
- conflict: multiple metadata-ready candidates declare the same identity.
- reserved: a tool declares a reserved identity.

Invalid candidates retain their diagnostics but do not acquire a validated identity. Repairing an invalid candidate can introduce a new conflict on the next catalog build.

An incomplete discovery produces no catalog entries.

Catalog construction does not grant trust, validate an executable tool definition or enable execution. Resolving a collision or moving an extension does not itself grant or transfer approval.

Catalog results are immutable observations of filesystem state, not immutable copies of the extension files. Further content verification is required before execution or retrieval.

Tools bundled beneath tools/ within eligible skills share the executable identity namespace with standalone tools. See examples/skills/README.md for a practical combined skill-and-tool example.

## Application management

The extension management service combines current persistent configuration with freshly constructed catalogs for all three extension kinds.

The service is exposed through dedicated Electron IPC handlers and the preload bridge. The Extensions section in the application Menu provides:

- Independent directory selection for tools, skills and reminders.
- Explicit creation of a missing configured directory.
- Resetting a configured location to its default.
- Restoring missing shipped Skills and Reminders at their default storage locations.
- Display of discovered extensions and validation diagnostics.
- Refresh on opening, after location operations and through a manual refresh button.

Loading configuration and discovery do not automatically create directories.

Extension location changes do not grant project-root authorization and do not move or delete existing extensions.

Location operations are rejected during active execution or application shutdown. Catalog results remain observations of filesystem state rather than executable snapshots.

The Menu also shows tool validation and trust states, offers Review for definition-ready candidates, and enables or disables tools through explicit user-controlled approval. Discovery alone never grants trust.

## Historical infrastructure verification checkpoint

As of 2026-12-05, the current shared infrastructure passed 101 extension tests and 96 workspace browser scenarios on both Windows and WSL Linux. Eight Windows manual Menu checks also passed.

This checkpoint describes the earlier shared-infrastructure stage. See the current dynamic tool verification status below.

## Dynamic tool definition

The initial dynamic tool definition is declarative. It is validated separately from common extension metadata.

The definition object requires these fields:

- description: Nonempty text, at most 1024 characters.
- runtime: node. Additional runtimes are outside the initial implementation.
- entrypoint: A portable .js or .cjs filename directly inside the tool directory. Helpers may be organized into subdirectories.
- platforms: A nonempty array of unique supported platform names, win32 and/or linux.
- arguments: An ordered array of at most 64 argument definitions.
- payload: none or text.

Unknown fields are rejected.

Each argument definition requires name and type. Optional fields are description, required and default.

Argument names use ASCII letters, digits, underscores and hyphens, beginning with a letter or underscore. Names are case-sensitive, unique, at most 64 characters, and cannot use unsafe object keys.

Supported argument types:

- string: Preserved as text, including explicit empty strings; NUL characters are rejected.
- integer: A decimal integer within JavaScript's safe integer range, without exponent notation, fractions, a leading plus sign or unnecessary leading zeros.
- boolean: Exactly true or false in Agent invocations.

The required flag defaults to false. Required arguments cannot declare defaults. Defaults must already have the declared JSON type. Optional arguments without defaults remain absent when omitted.

An example definition is:

    {
        "description": "Retrieve release information.",
        "runtime": "node",
        "entrypoint": "index.js",
        "platforms": ["win32", "linux"],
        "arguments": [
            {"name": "repository", "type": "string", "required": true},
            {"name": "limit", "type": "integer", "default": 5},
            {"name": "includePrereleases", "type": "boolean", "default": false}
        ],
        "payload": "none"
    }

The invocation normalizer converts raw Agent argument strings to declared types and applies defaults. It rejects missing required arguments, unknown arguments and invalid values.

A text payload requires exactly one fenced payload in the Agent invocation. Empty text is valid. The normalizer preserves the supplied payload string exactly and does not normalize line endings.

A none payload does not accept a fenced payload.

Tool definition inspection requires a metadata-ready tool catalog entry and verifies that the declared entrypoint is a nonempty regular file in the extension directory.

Definition validation and entrypoint inspection do not import, evaluate or execute implementation code.

A valid definition does not make a tool executable.

## Dynamic tool implementation interface

A Node.js tool exports a CommonJS function from its declared entrypoint. Using a .cjs extension is recommended to ensure CommonJS interpretation independently of surrounding package.json settings.

Example implementation:

    module.exports = async ({ args, payload, cwd }) => {
        console.log("Processing " + args.name);

        return {
            ok: true,
            output: "Finished processing " + args.name
        };
    };

The function receives normalized arguments including defaults, exact fenced text or null, and the current Agent project directory.

The function may return a result immediately or asynchronously.

Supported result fields:

- ok: Required boolean indicating success or failure.
- output: Optional text output.
- error: Required nonempty error message for failed results; prohibited for successful results.
- exitCode: Optional integer. Successful results may only specify zero.

Implementation loading failures, exceptions and invalid result objects become structured tool failures.

The worker launches in a separate managed process using the application's Node-capable executable. Electron is launched with ELECTRON_RUN_AS_NODE=1. Inherited NODE_OPTIONS are removed.

Requests and results are transported through IPC rather than interpolated into shell commands or command-line arguments.

The implementation executes with the current project as its working directory. In production, relative CommonJS imports resolve from a verified temporary bundle copy, not the installed extension directory.

Standard output and standard error are streamed as ordinary UTF-8 content. The final returned output is streamed after successful worker-process completion. The runtime returns completion metadata without duplicating output.

Worker-process exit and tool-result status are independent. A zero worker exit without a result is a protocol failure. A nonzero worker exit cannot establish successful tool execution.

The runtime checks platform availability and validates arguments before starting the worker.

Cancellation reuses the existing managed process lifecycle, including its Windows process-tree and Linux process-group termination behavior. Detached descendants or processes that otherwise escape normal process-tree management may survive cancellation.

The initial worker is non-interactive. Dynamic tools do not receive CopyTerminal's privileged root-management or output-control capabilities.

The runtime is an internal execution primitive. It does not grant authorization or validate trust fingerprints. Production callers must enforce the activation policy and current extension identity before invoking it.

A separate process is not a security sandbox. Dynamic tools execute with ordinary user permissions and may access resources beyond the selected project and extension directories.

Windows verification passed all 137 extension tests, including seven worker tests and fifteen managed runtime tests. The installed Electron 45.4.1 executable successfully ran the worker using embedded Node.js 24.22.3.

The initial worker remains non-interactive. Dynamic execution and trust integration have since passed Windows and WSL Linux regression; additional IPC resource limits remain a follow-up.

## Dynamic parsing and registry snapshots

The Agent parser accepts an optional Map of validated dynamic tool definitions. Without explicitly supplied definitions, dynamic invocation names are not recognized.

Dynamic invocation arguments use the existing key/value syntax. The parser validates arguments against the corresponding definition while retaining raw argument values and omission of optional arguments.

A dynamic text payload is parsed through the existing fenced-payload implementation. Its physical content and source offsets are preserved. Adjacent unexpected payload fences are rejected.

Dynamic tool definitions cannot replace built-in tools, documentation topics, directives or reserved internal module names. The parser and catalog use the same name-reservation policy.

RESERVED_TOOL_IDS lists public built-in tool and documentation topic names. INTERNAL_TOOL_IDS lists additional reserved internal module names. Both sets are enforced through isReservedToolId.

The tool registry snapshot builder consumes a common tools catalog and adds tool-specific validation without changing the original catalog.

Each candidate contains:

- entry: The original immutable catalog entry.
- status: The result of common metadata validation, tool definition inspection and platform availability checks.
- definition: The normalized immutable tool definition, or null when validation failed.
- diagnostics: The candidate's validation diagnostics.

Additional candidate statuses are definition-ready, invalid-definition and platform-unavailable.

Incomplete catalogs produce no registry candidates. Refreshing creates a new snapshot without mutating previous snapshots.

A definition-ready candidate is not an activated tool. Registry snapshots do not contain executable adapters, approval state or privileged runtime capabilities.

The authorized Agent registry consumes these snapshots only after verifying explicit user approval and matching bundle fingerprints.

Dynamic definitions do not alter the restricted Hotfix tool registry.

## Dynamic execution adapters

Execution adapters connect selected registry candidates to the existing Agent execution processor.

Adapter construction requires an explicit list of unique tool IDs and an authorization verifier. Selection alone does not grant authorization.

Only definition-ready candidates from a complete registry snapshot matching the current platform may be selected.

The resulting adapter registry is immutable. Its definition-map accessor returns an independent Map for parser integration.

Dynamic parser modules retain their raw arguments, payload and declared payload mode. The execution processor forwards these to the corresponding adapter.

Each invocation checks authorization before launching the managed runtime. Only an explicit true authorization decision permits execution. Cancellation and deadline checkpoints are checked before and after authorization.

The existing Agent processor provides execution ownership, section error policies, output processing, deadlines and cancellation. Dynamic execution does not introduce a separate Agent scheduler.

Ordinary tool output enters the existing Raw and Processed output pipeline. Section limits affect Processed output without discarding the corresponding Raw content or preventing tool completion.

The adapter does not provide privileged application capabilities to the extension worker.

The production authorization verifier validates current user approval and bundle identity on every invocation. Production execution uses verified temporary bundle copies. Permissive verifiers and direct installed-directory execution are restricted to internal low-level test composition.

Registry snapshots retain immutable definitions, verified documentation and approval bindings. Executable files are staged separately for each invocation.

## Approval and execution lifecycle

The combined tool registry includes standalone installations and tool bundles discovered beneath tools/ inside uniquely metadata-ready skills. All executable identities share the same namespace, definition validation and authorization lifecycle. Approval binds the actual canonical installation, not merely the tool ID or matching bundle bytes. Moving between installation origins requires fresh approval.

Skill listing, search and retrieval return bounded associated-tool discovery observations separately from the original LOD document. At most 16 references are returned per skill, with explicit omitted counts and incomplete-discovery representation. These observations do not establish executable definition validity or trust. The Skills browser displays the references, and manual attachments preserve them as historical descriptive context alongside the exact document. The Extensions Menu identifies each tool's source and manages approval through the shared Tools list.

A new tool is untrusted. Enable in the Extensions Menu requests explicit native confirmation for its identity, canonical directory and SHA-256 fingerprint. The application verifies the bundle before and after confirmation, then stores an approval revision in application-owned tool-trust.json. Disable clears the approved fingerprint. Observed changes, missing or ambiguous installations and unreadable content invalidate approval; restoring original bytes does not restore revoked trust.

Review displays a structured inventory and review request in a dedicated read-only Review output dialog and automatically copies the original prompt to the clipboard. The dialog supports explicit copying and selection without executing the tool or replacing execution output or History. It is intentionally separate from the main execution transcript. Review is optional. Untrusted tools receive security-audit and improvement prompts; unchanged enabled tools receive improvement prompts. Within the current application process, a retained successful Review observation binds subsequent approval to that version until Review is refreshed. Invalid manifests, invalid definitions, conflicting or reserved identities, and platform-unavailable tools have directory-specific repair Review controls. These cannot enable or disable tools and never create or replace trust-bound Review observations. Repair prompts include observed diagnostics and a complete bounded inventory when available; unsafe or incomplete inventories are explicitly reported without asserting a bundle fingerprint. A repaired tool must pass ordinary validation and user-controlled approval. Inventory line counting is bounded and explicitly reports unavailable counts.

Fingerprint version 1 includes every relative file and directory path, raw file SHA-256 and size, and POSIX executable bits. Limits are 10,000 entries, depth 32, 64 MiB per file and 128 MiB of file contents per bundle. Links, special objects, unsupported names and incomplete observations fail closed. Executable registry Help must be valid nonempty UTF-8, at most 256 KiB per tool; the selected documentation budget is 4 MiB including rendered definitions. An enabled tool with unverifiable Help is conservatively invalidated.

The live Agent registry lazily refreshes on requests, caches observations for up to ten seconds, and invalidates after management operations. Run preparation requests a fresh observation, creates a single-use ticket bound to the exact source, main frame and approval generation, and expires it after five minutes. Start rejects stale tickets and rechecks persistent approvals. Registry construction failures select built-ins only. Menu changes trigger revalidation of unchanged editor source; existing rendered forms are preserved rather than silently rebuilt. No background filesystem watcher is installed.

Help and parsing use the same selected registry; Help lists the available dynamic IDs and returns fingerprint-bound retained documentation. History retains descriptive invocation schemas and approved installation bindings. Rerunning a document with a different recorded installation or fingerprint requests explicit version acknowledgement, in addition to the ordinary duplicate-run policy. Historical metadata never grants execution approval.

Each invocation verifies the current approval, stages the complete approved bundle into a unique temporary directory, verifies the copy and rechecks source authorization before launch. The managed worker receives the staged entrypoint and current project cwd. Copies are removed after worker settlement, including handled failures and cancellation. The original bundle is not modified by the staging mechanism.

### Runtime constraints

Use .cjs and keep required relative dependencies inside the approved bundle. __dirname points to the temporary copy; use cwd for project operations. Do not rely on writes inside the copy being persistent or on dependencies resolved through ancestors of the original installation. External dependencies, absolute paths and resources outside the bundle are not fingerprinted. Staging preserves content and executable bits, not arbitrary filesystem metadata.

This is protection against ordinary source changes, not a sandbox or an atomic security guarantee against other processes with the same permissions. Executable extensions and shell commands retain ordinary user permissions. Approval is an application-controlled workflow, not protection against arbitrary same-user modification of application data. Abrupt termination or cleanup failure can leave temporary copies behind; automatic crash-recovery cleanup is not implemented. Detached descendants may escape ordinary process termination.

### Current verification status

The 24C.6c checkpoint passed 389 of 393 extension tests on Windows (four platform-specific skips), all 393 on WSL Linux, and 117 Electron workspace scenarios on both. Tests include live approval/disable, exact preparation tickets, real staged workers, historical version acknowledgement, and Stop/deadline cleanup. Electron fixtures exercise the real renderer and services with controlled confirmation responses, not every native desktop path. Full repository regression and native desktop acceptance remain separate checkpoints.