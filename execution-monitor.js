function getInputState(snapshot, input) {
    if (!snapshot?.tool || !snapshot.nativeInteraction) {
        return "unavailable";
    }

    const { mode, tool, section } = snapshot;

    const interactiveTool = mode === "shell" ||
        (mode === "agent" && ["exec", "pwsh", "bash"].includes(tool.name));

    if (!interactiveTool) return "unavailable";

    const matches = input && (
        mode === "shell"
            ? input.toolName === "shell" &&
                input.toolId === null &&
                input.sectionId === null
            : input.toolName === tool.name &&
                input.toolId === tool.id &&
                input.sectionId === section?.id
    );

    if (matches) {
        return snapshot.phase === "running" &&
            input.active && input.inputOpen && !input.terminationRequested &&
            !tool.skipRequested && !tool.terminationRequested
            ? "open" : "closed";
    }

    if (snapshot.phase !== "running" || tool.terminationRequested) {
        return "unavailable";
    }

    return "starting";
}

function readExecutionSnapshot({
    sender, activeSender, activeMode, finishingRun,
    modules, activeInteraction
}) {
    if (!activeMode) {
        return { ok: true, snapshot: null, finishing: false };
    }

    if (sender !== activeSender) {
        return {
            ok: false,
            error: "This window does not own the active execution."
        };
    }

    // Hotfix has its own execution and publication lifecycle.
    // Do not infer Agent operation state from a Hotfix run.
    if (activeMode !== "agent" && activeMode !== "shell") {
        return { ok: true, snapshot: null, finishing: false };
    }

    const current = modules[activeMode].getExecutionSnapshot();

    if (!current) {
        return {
            ok: true,
            snapshot: null,
            finishing: finishingRun === true
        };
    }

    if (current.mode !== activeMode) {
        return {
            ok: false,
            error: "Execution snapshot does not match the active mode."
        };
    }

    const input = activeInteraction?.getInputSnapshot() ?? null;

    return {
        ok: true,
        snapshot: {
            ...current,
            inputState: getInputState(current, input)
        },
        finishing: finishingRun === true
    };
}

function requestExecutionSkip({
    sender, activeSender, activeMode, finishingRun, closing,
    modules, request
}) {
    if (activeMode !== "agent" || finishingRun || closing) {
        return { ok: false, error: "No skippable Agent execution is available." };
    }

    if (sender !== activeSender) {
        return {
            ok: false,
            error: "This window does not own the active execution."
        };
    }

    // The scheduler validates the request and its exact operation identity.
    // The renderer's last snapshot is never treated as authorization.
    return modules.agent.requestSkip(request);
}

module.exports = {
    getInputState, readExecutionSnapshot, requestExecutionSkip
};