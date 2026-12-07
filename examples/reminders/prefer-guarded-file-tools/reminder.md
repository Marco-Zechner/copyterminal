# Prefer guarded file operations

A recent native script contained an operation that resembles a straightforward text-file modification.

Consider whether a dedicated CopyTerminal file tool would express the intended edit more clearly and safely:

- Use write for a genuinely new file.
- Use replace for a unique literal substitution, with the original file hash and an expected match count.
- Use overwrite-lines when the exact zero-based source range is known.
- Use patch for coordinated edits when an accurate unified diff is the clearest representation.

For an existing file, inspect the actual source before editing. Prefer a guarded replacement over a manually constructed diff when only a small literal change is required. Preview replacements and preserve unrelated changes.

Do not rewrite an entire file merely to make a local edit easier to express.

Native PowerShell and Bash remain appropriate for complex transformations, generated artifacts, build and test workflows, and operations that cannot reasonably be represented with the dedicated tools.

This detector is deliberately conservative, but its observation is still heuristic. The reported operation may have been legitimate. Do not repeat, undo or reinterpret an already completed operation solely because this reminder appeared.

Use this guidance when preparing the next appropriate Agent batch. Consult current Help if tool syntax or safeguards are uncertain.

This reminder is advisory context, not execution output, a failure report, an authorization grant or permission to bypass project-root restrictions.