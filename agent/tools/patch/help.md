# patch - Apply a guarded unified diff

## Purpose

Apply one or more precise changes to an existing text file.

## Syntax

```text
~~:patch path="src/main.js" dryRun=true
```
```diff
@@ -1,2 +1,2 @@
 const name = "example";
-const enabled = false;
+const enabled = true;
```

The invocation requires one nonempty fenced unified diff.

## Arguments

- `path`: Required existing text file.
- `dryRun`: Boolean, default false.
- `expectedHash`: Optional original SHA-256.

## Diff requirements

- Use standard hunk headers: `@@ -oldStart,oldCount +newStart,newCount @@`.
- Omitted counts mean 1.
- Nonempty ranges use one-based start lines. Zero-length ranges identify insertion positions by the number of preceding lines.
- Every record starts with a space for context, minus for removal or plus for addition.
- Blank records still require their operation prefix.
- Context, removal text and both old/new coordinates must match exactly.
- Hunk counts must agree with their bodies.
- Hunks must be ordered and non-overlapping, with no ambiguous duplicate insertion positions.
- Every hunk must contain an addition or removal.

Paired `---` and `+++` headers are optional and descriptive. The invocation path is authoritative.

## Behavior

Validates all hunks before modifying the target. No fuzzy positioning, offset correction or partial hunk application.

Dry runs do not write files and report current/proposed SHA-256 values. Successful applications report hunk count, added/removed lines and resulting hash.

Preserves supported encoding, BOM, uniform line endings and final-newline behavior.

## Limitations and errors

Existing-file replacement uses bounded Windows rename retries with repeated path, hash and cancellation checks. Persistent failures remain failures.

Single existing file only. Does not create, delete, rename or patch multiple files. `/dev/null` headers are rejected.

Final-newline markers must agree with the original and resulting file. Changing final-newline behavior is unsupported.

Invalid diff syntax, context or coordinate mismatches, unsupported formats, unsafe paths and hash mismatches fail without partially applying the patch.

Prefer dryRun=true followed by an application guarded with the returned current hash for substantial changes.