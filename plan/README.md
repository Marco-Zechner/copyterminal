# CopyTerminal Development Roadmap

This roadmap breaks the specification in raw.txt into incremental implementation tasks.

## Rules

- Treat raw.txt as the original specification.
- Read the current implementation before making changes.
- Reuse existing infrastructure wherever possible.
- Do not rewrite working functionality unnecessarily.
- Complete tasks in order unless their dependencies permit otherwise.
- Keep each implementation independently testable.
- Add regression tests for new behavior.
- Review the actual diff before committing.
- Update the corresponding task checkbox after successful verification.
- Commit each completed task separately.
- Do not push automatically.

## Phase 1 - Directory traversal

- [x] 01 - Shared traversal and Git-compatible ignore rules
- [x] 02 - Global ignore configuration UI
- [x] 03 - Optimize tree and search

## Phase 2 - Reliability and file operations

- [x] 04 - Structured tool results and failure handling
- [x] 05 - File modification safeguards
- [x] 06 - Replace tool improvements

## Phase 3 - Agent protocol and execution

- [x] 07 - Invocation syntax and parser robustness
- [x] 08 - Section directives and execution policies
- [x] 09 - Streaming output processor
- [x] 10 - Generic output compression
- [x] 11 - Output limits and truncation

## Phase 4 - New tools

- [x] 12 - Patch tool
- [x] 12.5 - Shared editor syntax highlighting
- [x] 12.6 - Unified workspace editors
- [x] 12.7 - Agent invalidation marker
- [x] 13 - Exec tool
- [x] 14 - Help tool and documentation

## Phase 5 - Application improvements

- [ ] 15 - Git commit reminders
- [ ] 15A - Test result detection and history summaries
- [ ] 15B - Grid-based tool rendering
- [ ] 15C - Duplicate execution protection
- [ ] 15D - Live syntax diagnostics
- [ ] 15E - Output syntax highlighting
- [ ] 15F - History source navigation
- [ ] 15G - Wrong-mode input detection
- [ ] 16A - Persistent root folder
- [ ] 16 - Multiple application instances
- [ ] 16B - Controlled root management
- [ ] 17 - Interactive shell investigation

## Phase 6 - Integration

- [ ] 18 - Final integration and regression testing

## Task workflow

1. Read the task and relevant sections of raw.txt.
2. Inspect the latest source and Git status.
3. Identify functionality that already exists.
4. Implement only the missing or incorrect behavior.
5. Run existing and new regression tests.
6. Verify relevant behavior in CopyTerminal.
7. Inspect the Git diff.
8. Mark the task complete.
9. Commit the completed task.

## Open design decisions

- Exact thresholds for common-prefix compression.
- Handling output budgets too small for complete summary metadata.
- Cancellation strategy for synchronous filesystem operations.
- Encoding support beyond UTF-8 and BOM-detected encodings.
- Whether regex replacement should become a supported feature.
- Architecture for genuinely interactive PowerShell sessions.

Resolve these decisions in their corresponding tasks.

Reminder: commit after completing each verified task.

## Single-version development policy

CopyTerminal has only one supported version. Backward compatibility with earlier versions is not a development requirement.

- Prefer the simplest and most appropriate design for the current version.
- Breaking changes to invocation syntax, arguments, defaults, internal contracts and configuration formats are allowed.
- Remove obsolete implementations and compatibility shims instead of maintaining multiple versions.
- Update affected tools, renderers, parsers, examples, tests and documentation together.
- Do not preserve old behavior solely for compatibility.
- Regression tests must verify current intended behavior, not obsolete contracts.
- Clearly communicate breaking changes and restart requirements.
- Continue protecting user files and configuration from unintended data loss.
