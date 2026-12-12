# Tool creation

Use this skill when the user requests a new dynamic CopyTerminal tool or changes to an existing one.

A tool is reusable executable functionality with a declarative invocation contract. A Skill is reusable guidance. Prefer an ordinary Skill when the workflow only requires instructions and existing tools.

## Workflow

1. Establish the intended behavior, inputs, outputs, failure cases and supported platforms. Inspect existing tools before creating a duplicate.
2. Retrieve current Help for extensions, then list configured extension locations and existing tool identities.
3. For a new standalone tool, use the create-tool action with a unique ID and the exact configured Tools root from the latest listing. If the root is missing, have the user create it through Menu.
4. Creation produces a starter bundle. It does not authorize editing its directory or executing its implementation.
5. Have the user explicitly authorize the bundle directory through the existing root controls. Switch only to an authorized directory and verify the resulting root.
6. Read the starter files, design the manifest and implement the requested behavior. Keep the manifest, implementation, Help and tests consistent.
7. Prefer a small implementation with explicit typed arguments, bounded operations and structured failure results. Treat invocation arguments and payloads as untrusted input.
8. Inspect and test the implementation in an appropriate user-authorized development environment. A syntax check or definition validation alone does not establish correctness.
9. Refresh the extension catalog and use validate-tool for the completed identity. Inspect any diagnostics rather than assuming a failed creation left no files.
10. Ask the user to review and explicitly approve the current executable fingerprint in the Extensions Menu. Never approve on the user's behalf.
11. Retrieve current general Help and the approved tool's individual Help. Exercise the actual Agent invocation using disposable test inputs.
12. Verify success, expected failures, output and side effects. Return to the previous authorized project root when appropriate.

## Important boundaries

Tool creation, filesystem-root authorization, definition validation and executable approval are independent operations.

A separate Node.js worker and a verified temporary bundle copy are not a security sandbox. Dynamic tools execute with ordinary user permissions. Relative imports resolve from the temporary copy; use the provided cwd for project operations.

Do not bypass a denied root switch using shell commands. Do not use manual execution of an unapproved tool as a substitute for application approval.

When modifying an existing tool, inspect its current files and preserve unrelated user changes. Observed bundle changes can invalidate approval. Refresh Review and obtain fresh explicit approval before invoking the changed version.

Retrieve LOD0 for a worked implementation example, detailed contracts and troubleshooting. Use current Help if any contract differs from this guidance.