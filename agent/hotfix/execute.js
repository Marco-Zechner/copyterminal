const { parse } = require("./parser");
const { createSnapshot } = require("./document");
const { getTool, getToolArguments } = require("./registry");
const { buildExecutionPlan } = require("./execution-plan");
const { validateToolResult } = require("../tools/tool-result");
const { createSectionDeadline } = require("../section-deadline");

function acceptToolProposal(snapshot, result, checkpoint) {
    if (!result.ok) {
        throw new Error("Cannot accept a failed Hotfix tool result.");
    }

    const hasSource = Object.hasOwn(result, "proposedSource");

    if (!hasSource) {
        if (result.changed === true) {
            throw new Error("Changed Hotfix result is missing its proposed source.");
        }

        return snapshot;
    }

    if (result.dryRun === true || result.changed !== true ||
        typeof result.proposedSource !== "string") {
        throw new Error("Invalid Hotfix document proposal.");
    }

    const next = createSnapshot(result.proposedSource, checkpoint);

    if (next.hash !== result.proposedHash) {
        throw new Error("Hotfix proposal hash verification failed.");
    }

    if (next.source === snapshot.source) {
        throw new Error("Changed Hotfix result contains an identical document.");
    }

    return next;
}

function* scheduleExecution({ input, agentSource, signal, checkpoint: externalCheckpoint, onResult = () => {}, onLifecycle = () => {} } = {}) {
    const outcomes = [];
    const errors = [];
    let original = null;
    let working = null;
    let plan = null;
    let timedOutSections = 0;

    function checkpoint() {
        signal?.throwIfAborted();
        externalCheckpoint?.();
        signal?.throwIfAborted();
    }

    function failure(error, extra = {}) {
        return {
            ok: false,
            changed: false,
            error: error?.message || String(error),
            cancelled: signal?.aborted === true,
            ...(original ? { originalHash: original.hash } : {}),
            requestedToolCalls: plan?.requestedToolCalls ?? 0,
            timedOutSections,
            outcomes,
            errors,
            ...extra
        };
    }

    function record(section, item, status, error = null) {
        const outcome = {
            sectionId: section.id,
            toolId: item.id,
            moduleIndex: item.moduleIndex,
            type: item.module.type,
            status,
            ...(error ? { error } : {})
        };

        outcomes.push(outcome);
        return outcome;
    }

    try {
        checkpoint();

        const parsed = parse(input);

        if (!parsed.ok) {
            return failure(parsed.error, { diagnostic: parsed });
        }

        plan = buildExecutionPlan(parsed.modules);
        original = createSnapshot(agentSource, checkpoint);
        working = original;

        onLifecycle("plan", { requestedToolCalls: plan.requestedToolCalls, sections: plan.sections });

        let stopped = false;

        for (const section of plan.sections) {
            let skipSection = stopped;
            let sectionFailed = false;
            let timedOut = false;
            const clock = createSectionDeadline(section.settings.timeout, { maxPauseMs: 0 });

            function expireSection() {
                if (timedOut) return;

                timedOut = true;
                timedOutSections++;
                sectionFailed = true;
                skipSection = true;

                const reason = `Section deadline exceeded (${section.settings.timeout} ms).`;
                errors.push(reason);

                onLifecycle("section-failed", { sectionId: section.id, error: reason, timedOut: true });

                if (section.settings.error === "stop") stopped = true;
            }

            function checkSectionDeadline() {
                checkpoint();

                if (clock.remainingTime() <= 0) {
                    const error = new Error(`Section deadline exceeded (${section.settings.timeout} ms).`);
                    error.code = "HOTFIX_SECTION_TIMEOUT";
                    throw error;
                }
            }

            onLifecycle("section-start", {
                sectionId: section.id,
                title: section.settings.title,
                settings: section.settings,
                implicit: section.implicit,
                skipped: stopped
            });

            for (const item of section.items) {
                checkpoint();

                if (!skipSection && clock.remainingTime() <= 0) {
                    expireSection();
                }

                if (skipSection) {
                    const outcome = record(section, item, "skipped", "Skipped by Hotfix error policy.");
                    onLifecycle("tool-end", outcome);
                    continue;
                }

                const module = item.module;
                const args = getToolArguments(module);

                onLifecycle("tool-start", {
                    sectionId: section.id,
                    toolId: item.id,
                    title: module.type,
                    moduleIndex: item.moduleIndex
                }, args);

                checkpoint();

                let result = null;
                let next = working;
                let toolError = null;

                try {
                    // Invocation formatting and output delivery are part of
                    // the cumulative section deadline.
                    checkSectionDeadline();

                    result = validateToolResult(yield {
                        type: module.type,
                        args,
                        snapshot: working,
                        sectionId: section.id,
                        toolId: item.id,
                        settings: section.settings,
                        deadline: clock.deadline,
                        context: {
                            signal,
                            checkpoint: checkSectionDeadline,
                            validCodeBlock: module.validCodeBlock
                        }
                    });

                    checkSectionDeadline();

                    if (result.ok) {
                        next = acceptToolProposal(working, result, checkSectionDeadline);
                    } else {
                        toolError = result.error;
                    }
                    checkSectionDeadline();
                } catch (error) {
                    checkpoint();

                    if (error?.code === "HOTFIX_SECTION_TIMEOUT" || clock.remainingTime() <= 0) {
                        const reason = `Section deadline exceeded (${section.settings.timeout} ms).`;
                        const outcome = record(section, item, "interrupted", reason);

                        onResult(null, outcome);
                        onLifecycle("tool-end", outcome);
                        expireSection();
                        continue;
                    }

                    toolError = error?.message || String(error);
                }

                if (toolError !== null) {
                    const outcome = record(section, item, "failed", toolError);

                    errors.push(toolError);
                    sectionFailed = true;

                    onResult(result, outcome);
                    onLifecycle("tool-end", outcome);
                    onLifecycle("section-failed", { sectionId: section.id, error: toolError });
                    checkpoint();

                    if (clock.remainingTime() <= 0) {
                        expireSection();
                        continue;
                    }

                    switch (section.settings.error) {
                        case "stop":
                            stopped = true;
                            skipSection = true;
                            break;
                        case "skip-section":
                            skipSection = true;
                            break;
                        case "continue-next-tool":
                            break;
                        default:
                            throw new Error("Invalid Hotfix error policy.");
                    }

                    continue;
                }

                const outcome = record(section, item, "done");

                onResult(result, outcome);
                onLifecycle("tool-end", outcome);
                checkpoint();

                // The operation returned successfully, so its completed
                // outcome remains accurate. Output delivery can nevertheless
                // exhaust the section deadline and invalidate publication.
                working = next;

                if (clock.remainingTime() <= 0) {
                    expireSection();
                }
            }

            checkpoint();

            if (!skipSection && clock.remainingTime() <= 0) {
                expireSection();
            }

            onLifecycle("section-end", {
                sectionId: section.id,
                status: timedOut ? "interrupted" : sectionFailed ? "failed" : skipSection ? "skipped" : "done"
            });
        }

        checkpoint();

        // Continuation policies permit diagnostics, never partial publication.
        if (errors.length) {
            return failure(errors[0]);
        }

        const changed = working.source !== original.source;

        return {
            ok: true,
            changed,
            originalHash: original.hash,
            proposedHash: working.hash,
            ...(changed ? { proposedSource: working.source } : {}),
            requestedToolCalls: plan.requestedToolCalls,
            timedOutSections,
            outcomes,
            errors
        };
    } catch (error) {
        return failure(error);
    }
}

function dispatchLocal(request) {
    return getTool(request.type).run(request.args, request.snapshot, request.context);
}

function execute(options = {}) {
    const scheduler = scheduleExecution(options);
    let step = scheduler.next();

    while (!step.done) {
        let result;

        try {
            result = dispatchLocal(step.value);
        } catch (error) {
            step = scheduler.throw(error);
            continue;
        }

        step = scheduler.next(result);
    }

    return step.value;
}

async function executeAsync(options = {}, dispatch = dispatchLocal) {
    if (typeof dispatch !== "function") {
        throw new TypeError("Hotfix dispatch must be a function.");
    }

    const scheduler = scheduleExecution(options);
    let step = scheduler.next();

    while (!step.done) {
        let result;

        try {
            result = await dispatch(step.value);
        } catch (error) {
            step = scheduler.throw(error);
            continue;
        }

        step = scheduler.next(result);
    }

    return step.value;
}

module.exports = { execute, executeAsync };