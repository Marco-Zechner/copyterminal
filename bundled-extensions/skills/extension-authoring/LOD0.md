# Extension authoring - Detailed reference

## 1. Use the correct extension kind

Skills contain reusable instructions. Tools contain executable implementations. Reminders contain guidance associated with supported application-owned detection.

These kinds share common manifest metadata but have different activation and execution properties.

Use current extensions Help for the authoritative contracts and configured storage locations.

## 2. Create a Skill bundle

Choose a unique portable lowercase identity, such as project-verification.

An ordinary Skill contains:

    project-verification/
        extension.json
        LOD2.md
        LOD1.md
        LOD0.md

Example extension.json:

    {
        "version": 1,
        "kind": "skills",
        "id": "project-verification",
        "definition": {}
    }

The directory name is organizational; the validated manifest identity determines retrieval and conflict handling.

Do not create a duplicate identity elsewhere under the configured Skills root.

A manifest establishes a discovery boundary. Organizational directories may contain several separate Skill bundles.

### LOD2 - Discovery

Example:

    Verify project changes using targeted regression tests, actual exit
    codes, Git diff review and explicit distinctions between automated
    and manual acceptance.

Use literal searchable terms that an LLM might use to discover the Skill.

Search matches all whitespace-separated query terms case-insensitively against the ID and LOD2 description. It is not semantic similarity search.

The current maximum LOD2 size is 2 KiB.

### LOD1 - Routine workflow

Example:

    Inspect the current project root and Git status.
    Identify affected tests and configuration.
    Run targeted tests and inspect actual exit codes.
    Review the resulting diff and report unresolved failures.
    Commit only when authorized.

LOD1 should be sufficient for the common case without requiring complete LOD0 retrieval.

The current maximum LOD1 size is 16 KiB.

### LOD0 - Complete reference

Include detailed cases, domain-specific constraints, examples, troubleshooting and recovery procedures.

Avoid repeating every general SystemPrompt instruction unless it is materially relevant to the Skill's workflow.

The current maximum LOD0 size is 256 KiB.

All documents must be nonempty valid UTF-8 without NUL characters.

Write the manifest after the required documents when authoring a new bundle so ordinary discovery does not prematurely observe incomplete metadata.

## 3. Verify Skill discovery and retrieval

Example Agent invocations:

    ~~:extensions action=list-skills
    ~~:extensions action=search-skills query="project verification"
    ~~:extensions action=get-skill id="project-verification" lod=2
    ~~:extensions action=get-skill id="project-verification" lod=1
    ~~:extensions action=get-skill id="project-verification" lod=0

These are snippets for a valid Agent batch, not a complete batch by themselves.

Check discovery completeness, candidate status, identity and diagnostics.

The retrieved JSON content field contains the exact document text. Decode the string and compare its content and hash to the intended file.

Search should discover a Skill without requiring retrieval of its full instructions.

The manual Skills browser allows users to preview and attach a selected document to a completed execution. Verify that copied attachments remain separate from the original transcript.

History retains the selected document version rather than automatically reloading its current installed content.

## 4. Create a contextual reminder

Use the existing supported detector list from authoritative extensions Help.

For an example using the native-file-tool detector:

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

This example uses the identity of an existing distributed reminder. Do not create a second installation of that identity.

A reminder contains extension.json and reminder.md.

The guidance should explain why a simple native file operation may be better expressed with dedicated guarded file tools. It should also acknowledge that complex transformations and generated artifacts can legitimately require native scripts.

A useful reminder is specific:

- Identify the observed class of operation.
- Suggest a concrete alternative.
- Explain when the alternative is appropriate.
- Preserve valid exceptions.
- Avoid asking the LLM to repeat or undo completed operations merely because a reminder appeared.

Do not treat advisory detection as a security finding.

The current reminder document limit is 8 KiB. Priority and cooldown are bounded integers; consult current Help for their exact ranges and defaults.

Cooldowns count intervening completed Agent runs rather than wall-clock time.

A reminder cannot add an arbitrary detector through its manifest. It selects a supported application-owned detector. If the desired behavior is not supported, propose a detector implementation with explicit bounded evidence and regression tests.

Do not attempt to express arbitrary executable code, shell commands or unconstrained matching logic as a reminder definition.

## 5. Verify reminder behavior

Install a new reminder only in a user-authorized location.

Use Menu to inspect its definition status and enable settings. Do not change global or individual policy without the user's direction.

Use a harmless disposable fixture for a triggering execution.

Verify:

- An eligible observation produces the intended guidance.
- The guidance is separate from original execution output.
- The original execution success or failure remains unchanged.
- Unrelated runs do not trigger the reminder.
- Cooldown and enable settings behave as documented.
- Excluding guidance from a History entry affects only copied context.
- Later document changes do not rewrite historical guidance.

A narrow detector may miss legitimate examples. Inspect the detector's actual documented scope before diagnosing a failure.

## 6. Associated executable tools

A Skill may contain a tools directory holding ordinary executable bundles.

Associated and standalone tools share one global executable identity namespace.

Use the tool-creation Skill for implementation guidance. The extensions create-tool action creates standalone starters only.

Retrieving a Skill or observing its associated-tool metadata does not validate or approve those implementations.

Any associated executable tool requires the ordinary explicit fingerprint approval workflow.

## 7. Distribution and maintenance

A reusable bundle should include all required documents and dependencies.

Avoid credentials, machine-specific paths and unrelated project data.

Document platform requirements and installation steps when distributing a bundle.

Never overwrite an existing user installation merely because a newer shipped version exists. Treat user-controlled extensions as independent copies.

Inspect changed or incomplete bundles and repair only the intended files. Preserve user modifications and use ordinary guarded file operations.

Keep exact invocation details in authoritative Help and use Skills to describe useful procedures.

A Skill or reminder is guidance, not authority to change permissions, execute unapproved tools or bypass application safeguards.