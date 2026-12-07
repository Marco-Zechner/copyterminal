function createToolApprovalConfirmation({ getOwner, showMessageBox, assertCanChange }) {
    if (![getOwner, showMessageBox, assertCanChange].every(value => typeof value === "function")) {
        throw new Error("Tool approval requires an application-owned confirmation dialog.");
    }

    return async function confirmApproval(observation) {
        assertCanChange();

        const owner = getOwner();
        const approval = observation?.approval;

        if (!owner || !approval || observation.candidate?.status !== "definition-ready") {
            throw new Error("No current tool installation is available for confirmation.");
        }

        const origin = observation.candidate.entry?.origin;
        const options = {
            type: "warning",
            title: "Approve dynamic tool",
            message: `Approve "${approval.id}"?`,
            detail: [
                `Tool directory: ${approval.directory}`,
                `Configured root: ${approval.root}`,
                ...(origin?.kind === "skill" ? [
                    `Installation: Skill ${origin.skillId}`, `Containing skill: ${origin.skillDirectory}`
                ] : origin?.kind === "standalone" ? ["Installation: Standalone Tools"] : []),
                `Bundle SHA-256: ${approval.fingerprint}`,
                "",
                "Dynamic tools execute with your ordinary user permissions. They may access files, launch processes or communicate with external services.",
                "",
                "Fingerprint verification is not a security sandbox or a guarantee that the implementation is safe.",
                "",
                "Review is optional, but approve only implementations you are willing to trust.",
                "",
                "This saves your approval. The approved version becomes eligible for subsequent Agent executions after verification."
            ].join("\n"),
            buttons: ["Cancel", "Approve"],
            defaultId: 0,
            cancelId: 0,
            noLink: true
        };

        const result = await showMessageBox(owner, options);

        // The requesting window and application state must still be
        // valid before the trust service performs its final verification.
        assertCanChange();

        if (getOwner() !== owner) {
            throw new Error("The approval dialog's requesting window changed.");
        }

        return result?.response === 1;
    };
}

module.exports = { createToolApprovalConfirmation };