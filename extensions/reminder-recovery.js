const EDIT_TOOLS = new Set(["write", "replace", "overwrite-lines", "patch", "delete"]);

// This observation establishes invocation ordering, not a filesystem diff.
// Even a successful edit operation may have made no effective changes.
function detectPartialBatchFailure(records) {
    let completedEdit = null;

    for (const record of records) {
        if (!record || !Number.isSafeInteger(record.ordinal) || record.ordinal < 1) continue;

        if (completedEdit && record.status === "failed" && record.ordinal > completedEdit.ordinal) {
            return Object.freeze({
                ordinal: completedEdit.ordinal,
                tool: completedEdit.module.type,
                operation: "recover-partial-batch",
                suggestedTools: Object.freeze(["verify-root", "read", "git"]),
                reason: `A completed file-edit invocation precedes failed invocation ${record.ordinal}. Earlier effects may remain; inspect actual state before retrying.`
            });
        }

        if (completedEdit || record.status !== "done"
            || record.module?.dynamicTool === true || !EDIT_TOOLS.has(record.module?.type)) {
            continue;
        }

        const dryRun = record.module.args?.dryRun;

        // Only accept an omitted dry-run setting or its explicit false
        // representation. Unknown values do not establish an applied edit.
        if (dryRun !== undefined && dryRun !== false && dryRun !== "false") continue;

        completedEdit = record;
    }

    return null;
}

module.exports = { detectPartialBatchFailure };