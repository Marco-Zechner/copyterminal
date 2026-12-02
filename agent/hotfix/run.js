const { execute, executeAsync } = require("./execute");
const { toolNames } = require("./registry");
const { ARGUMENTS } = require("./schema");
const { toolCall } = require("../tools/text-utils");
const { createOutputProcessor } = require("../modules/text/output-processor");

function* runLifecycle({ input, agentSource, signal, checkpoint, onOutput = () => {} } = {}) {
    const startedAt = Date.now();
    const processor = createOutputProcessor({ onOutput });

    const stats = {
        requestedToolCalls: 0,
        startedToolCalls: 0,
        returnedToolCalls: 0,
        failedToolCalls: 0,
        skippedToolCalls: 0,
        interruptedToolCalls: 0,
        outputChars: 0
    };

    let activeSection = null;
    let activeTool = null;
    let activeToolReturned = false;

    const suppressedSummaries = [];
    let plannedSections = [];
    const completedTools = new Map();
    const completedSections = new Set();
    const plannedTools = new Map();

    function emit(text, structural = false, metadata = {}) {
        stats.outputChars += text.length;

        processor.write(text, {
            stream: "agent",
            kind: structural ? "structural" : "content",
            ...metadata
        });
    }

    function structural(text, metadata) {
        emit(text, true, metadata);
    }

    function event(name, metadata = {}) {
        processor.write("", { stream: "ui", event: name, ...metadata });
    }

    function closeTool(metadata) {
        const { status } = metadata;

        const planned = plannedTools.get(metadata.toolId);

        if (!planned || planned.sectionId !== metadata.sectionId ||
            completedTools.has(metadata.toolId)) {
            throw new Error(`Invalid or duplicate Hotfix tool outcome: ${metadata.toolId}`);
        }

        metadata = {
            ...metadata,
            moduleIndex: planned.moduleIndex,
            type: planned.type
        };

        completedTools.set(metadata.toolId, metadata);

        if (activeTool?.toolId === metadata.toolId) {
            processor.flush();
            processor.setToolOwner(null);
            activeTool = null;
            activeToolReturned = false;
        }

        if (status === "failed") stats.failedToolCalls++;
        if (status === "skipped") stats.skippedToolCalls++;
        if (status === "interrupted") stats.interruptedToolCalls++;

        event("tool-end", metadata);
    }

    function closeSection(metadata) {
        const outputStats = processor.endSection();
        completedSections.add(metadata.sectionId);

        if (outputStats &&
            (outputStats.omittedChars || outputStats.truncatedLines) &&
            ["none", "indicator"].includes(outputStats.summaryMode)) {
            suppressedSummaries.push({
                sectionId: metadata.sectionId,
                stats: outputStats
            });
        }

        activeSection = null;

        event("section-end", {
            ...metadata,
            ...(outputStats ? { outputStats } : {})
        });
    }

    function formatInvocation(type, args) {
        if (type === "echo") {
            return toolCall(type, typeof args === "string" ? args : "");
        }

        const keys = ARGUMENTS[type];

        if (!keys) throw new Error(`Unknown Hotfix invocation: ${type}`);

        const parameters = keys.filter(key => args[key] !== undefined)
            .map(key => `${key}=${JSON.stringify(args[key])}`).join(" ");

        return toolCall(type, parameters);
    }

    function lifecycle(name, metadata, args) {
        switch (name) {
            case "plan":
                stats.requestedToolCalls = metadata.requestedToolCalls;
                plannedSections = metadata.sections;

                for (const section of plannedSections) {
                    for (const item of section.items) {
                        if (plannedTools.has(item.id)) {
                            throw new Error(`Duplicate planned Hotfix tool: ${item.id}`);
                        }

                        plannedTools.set(item.id, {
                            sectionId: section.id,
                            moduleIndex: item.moduleIndex,
                            type: item.module.type
                        });
                    }
                }

                structural(`Tool calls requested: ${stats.requestedToolCalls}\r\n`);
                structural("========== RUN OUTPUT ==========\r\n");
                break;

            case "section-start": {
                const { skipped, ...details } = metadata;

                processor.beginSection(details.settings, details.sectionId);
                activeSection = details;

                event(name, details);
                break;
            }

            case "tool-start":
                processor.setToolOwner(metadata.toolId);
                activeTool = metadata;
                activeToolReturned = false;
                stats.startedToolCalls++;

                event(name, metadata);
                structural(formatInvocation(metadata.title, args));
                processor.flush();
                break;

            case "tool-end":
                closeTool(metadata);
                break;

            case "section-end":
                closeSection(metadata);
                break;

            case "section-failed":
                if (metadata.timedOut) {
                    structural(`[Section timeout] ${metadata.error}\r\n`);
                }
                event(name, metadata);
                break;

            default:
                throw new Error(`Unknown Hotfix lifecycle event: ${name}`);
        }
    }

    function resultOutput(result, outcome) {
        if (result !== null && !activeToolReturned) {
            stats.returnedToolCalls++;
            activeToolReturned = true;
        }

        // Only textual output and its structural boundaries are forwarded.
        // Proposed document sources remain inside the execution core.
        const output = result?.output;

        if (typeof output === "string" && output.length) {
            const prefix = result.structuralPrefixChars ?? 0;
            const contentEnd = output.length - (result.structuralSuffixChars ?? 0);

            if (prefix) structural(output.slice(0, prefix));
            if (contentEnd > prefix) emit(output.slice(prefix, contentEnd));
            if (contentEnd < output.length) structural(output.slice(contentEnd));
        }

        if (outcome.status === "failed" && (!output || result?.ok !== false)) {
            structural(`[Hotfix tool error] ${outcome.error}\r\n`);
        }

        processor.flush();
    }

    structural([
        "========== RUN PREFIX ==========",
        "Mode: Hotfix",
        "Target: agent-input",
        `Available tools: ${toolNames.join(", ")}`,
        "Available directives: section",
        `Started: ${new Date(startedAt).toLocaleString()}`,
        "Atomic working-copy execution; Agent input is not executed.",
        ""
    ].join("\r\n"));

    const result = yield {
        input, agentSource, signal, checkpoint,
        onLifecycle: lifecycle,
        onResult: resultOutput
    };

    // A cooperative cancellation or unexpected failure can interrupt the
    // core before its normal lifecycle callbacks close the current tool.
    if (activeTool) {
        closeTool({
            sectionId: activeTool.sectionId,
            toolId: activeTool.toolId,
            status: result.cancelled ? "interrupted" : "failed",
            error: result.error ?? "Execution interrupted."
        });
    }

    if (activeSection) {
        const section = plannedSections.find(item => item.id === activeSection.sectionId);

        for (const item of section?.items ?? []) {
            if (completedTools.has(item.id)) continue;

            closeTool({
                sectionId: section.id,
                toolId: item.id,
                status: "skipped",
                error: result.error ?? "Execution interrupted."
            });
        }

        closeSection({
            sectionId: activeSection.sectionId,
            status: result.cancelled ? "interrupted" : "failed"
        });
    }

    for (const section of plannedSections) {
        if (completedSections.has(section.id)) continue;

        for (const item of section.items) {
            if (completedTools.has(item.id)) continue;

            closeTool({
                sectionId: section.id,
                toolId: item.id,
                status: "skipped",
                error: result.error ?? "Execution interrupted."
            });
        }

        event("section-end", { sectionId: section.id, status: "skipped" });
        completedSections.add(section.id);
    }

    processor.flush();

    if (!result.ok) {
        structural(`[Hotfix failed] ${result.error}\r\n`);
        structural("Working-copy changes discarded. No document proposal returned.\r\n");
    } else if (result.changed) {
        structural("Hotfix succeeded. Document proposal ready for revision-checked editor publication.\r\n");
        structural(`Original SHA-256: ${result.originalHash}\r\n`);
        structural(`Proposed SHA-256: ${result.proposedHash}\r\n`);
    } else {
        structural("Hotfix succeeded. Agent document unchanged.\r\n");
    }

    const duration = ((Date.now() - startedAt) / 1000).toFixed(2);
    const footer = [
        "",
        "========== RUN SUFFIX ==========",
        `Exit code: ${result.cancelled ? "n/a" : result.ok ? 0 : 1}`,
        `Signal: ${result.cancelled ? "stopped" : "none"}`,
        `Duration: ${duration} seconds`,
        `Tool calls requested: ${result.requestedToolCalls}`,
        `Tool calls started: ${stats.startedToolCalls}`,
        `Tool calls returned: ${stats.returnedToolCalls}`,
        `Tool execution failures (thrown/structured): ${stats.failedToolCalls}`,
        `Tool calls skipped: ${stats.skippedToolCalls}`,
        `Tool calls interrupted: ${stats.interruptedToolCalls}`,
        `Sections timed out: ${result.timedOutSections ?? 0}`,
        `Run output: ${stats.outputChars.toLocaleString()} characters`
    ];

    const navigationMarkers = [];
    let offset = footer.join("\r\n").length + 2;

    for (const { sectionId, stats: output } of suppressedSummaries) {
        const line = `Limited output (${sectionId}): O=${output.omittedChars} L=${output.truncatedLines} C=${output.truncatedChars} M=${output.compactLines}`;

        navigationMarkers.push({
            sectionId, kind: "omission-footer",
            start: offset, end: offset + line.length + 2
        });

        footer.push(line);
        offset += line.length + 2;
    }

    footer.push(
        `Finished: ${new Date().toLocaleString()}`,
        "========== END RUN ==========",
        ""
    );

    processor.write(footer.join("\r\n"), {
        stream: "ui",
        kind: "structural",
        navigationMarkers
    });

    processor.flush();

    return {
        ...result,
        outcomes: Array.from(plannedTools.keys(), toolId => {
            const outcome = completedTools.get(toolId);

            if (!outcome) {
                throw new Error(`Missing final Hotfix tool outcome: ${toolId}`);
            }

            return { ...outcome };
        }),
        code: result.cancelled ? null : result.ok ? 0 : 1,
        signal: result.cancelled ? "stopped" : null,
        stats: { ...stats }
    };
}

function run(options = {}) {
    const lifecycle = runLifecycle(options);
    const step = lifecycle.next();
    return lifecycle.next(execute(step.value)).value;
}

async function runAsync(options = {}, dispatch) {
    const lifecycle = runLifecycle(options);
    const step = lifecycle.next();
    return lifecycle.next(await executeAsync(step.value, dispatch)).value;
}

module.exports = { run, runAsync };