const { performance } = require("node:perf_hooks");
const { isDeepStrictEqual } = require("node:util");

const { createReminderService } = require("./reminder-service");
const { detectNativeFileTool } = require("./reminder-native-file-tool");
const { detectPartialBatchFailure } = require("./reminder-recovery");
const { isEligible } = require("./reminder-policy");

const MAX_RECORDS = 4096;
const MAX_NATIVE_CANDIDATES = 8;
const MAX_GUIDANCE_READS = 8;
const MAX_DELIVERED_REMINDERS = 3;
const MAX_SERIALIZED_ENTRY_BYTES = 16 * 1024;
const MAX_EVALUATION_MS = 6000;
const MAX_DIAGNOSTICS = 12;

const NATIVE_TOOLS = new Set(["pwsh", "bash"]);
const SETTLED_STATUSES = new Set(["done", "failed"]);

function compareText(first, second) {
    return first < second ? -1 : first > second ? 1 : 0;
}

function isReminderId(value) {
    return typeof value === "string" && value.length <= 64
        && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
}

function collectCandidates(records) {
    if (!Array.isArray(records)) {
        throw new Error("Expected settled Agent invocation records.");
    }

    const candidates = [];
    let limited = records.length > MAX_RECORDS;

    for (let i = 0; i < Math.min(records.length, MAX_RECORDS); i++) {
        const record = records[i];

        if (!record || !SETTLED_STATUSES.has(record.status)
            || !Number.isSafeInteger(record.ordinal) || record.ordinal < 1
            || !NATIVE_TOOLS.has(record.module?.type)
            || record.module.dynamicTool === true
            || typeof record.module.value !== "string"
            || !record.module.value.trim()) {
            continue;
        }

        if (candidates.length === MAX_NATIVE_CANDIDATES) {
            limited = true;
            break;
        }

        candidates.push(record);
    }

    return { candidates, limited };
}

function normalizeTrigger(observation, record) {
    if (!observation || observation.detector !== "native-file-tool"
        || observation.tool !== record.module.type
        || !["write-text", "append-text", "replace-text"].includes(observation.operation)
        || !Array.isArray(observation.suggestedTools)
        || !observation.suggestedTools.length
        || observation.suggestedTools.length > 3
        || !observation.suggestedTools.every(name => ["write", "replace", "overwrite-lines"].includes(name))
        || typeof observation.reason !== "string"
        || !observation.reason.trim()
        || observation.reason.length > 512) {
        throw new Error("Invalid native-file-tool observation.");
    }

    return Object.freeze({
        ordinal: record.ordinal,
        tool: observation.tool,
        operation: observation.operation,
        suggestedTools: Object.freeze([...observation.suggestedTools]),
        reason: observation.reason
    });
}

function sameInstallation(catalog, candidate, document) {
    return document.id === candidate.id
        && document.root === catalog.canonicalRoot
        && document.directory === candidate.directory
        && document.relativePath === candidate.relativePath
        && isDeepStrictEqual(document.definition, candidate.definition);
}

// Dependency injection is application-owned and is used by tests to
// exercise cancellation and failures. Reminder manifests cannot supply
// a detector function, a service or an executable entrypoint.
function createReminderEngine({
    config,
    service,
    policy = config?.reminderPolicy,
    detect = detectNativeFileTool,
    timeoutMs = MAX_EVALUATION_MS
} = {}) {
    const reminders = service ?? createReminderService({ config });

    if (typeof reminders.list !== "function" || typeof reminders.get !== "function"
        || typeof detect !== "function"
        || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_EVALUATION_MS) {
        throw new Error("Invalid reminder evaluation configuration.");
    }

    async function evaluate(records, { signal } = {}) {
        const entries = [];
        const diagnostics = [];
        let limited = false;

        function report() {
            return Object.freeze({
                entries: Object.freeze([...entries]),
                diagnostics: Object.freeze([...diagnostics]),
                limited
            });
        }

        // Do not copy exception messages from native parsers, extension
        // files or inspected scripts into returned contextual guidance.
        function diagnose(code, id) {
            const reminderId = isReminderId(id) ? id : null;

            if (diagnostics.length >= MAX_DIAGNOSTICS) {
                limited = true;
                return;
            }

            if (diagnostics.some(item => item.code === code && item.id === reminderId)) return;

            diagnostics.push(Object.freeze({ code, id: reminderId }));
        }

        const controller = new AbortController();
        const combinedSignal = signal
            ? AbortSignal.any([signal, controller.signal])
            : controller.signal;

        const deadline = performance.now() + timeoutMs;
        const timer = setTimeout(() => controller.abort(new Error("Reminder evaluation deadline.")), timeoutMs);

        timer.unref?.();

        function check() {
            if (performance.now() >= deadline && !controller.signal.aborted) {
                controller.abort(new Error("Reminder evaluation deadline."));
            }

            combinedSignal.throwIfAborted();
        }

        const context = { signal: combinedSignal, checkpoint: check };

        try {
            check();

            const selected = collectCandidates(records);
            limited = selected.limited;
            const observedPolicy = policy?.beginRun();
            check();

            if (observedPolicy?.enabled === false) return report();

            const recoveryTrigger = detectPartialBatchFailure(records.slice(0, MAX_RECORDS));
            if (!selected.candidates.length && !recoveryTrigger) return report();

            let catalog;

            try {
                catalog = await reminders.list(context);
                check();
            } catch {
                check();
                diagnose("DISCOVERY_FAILED");
                return report();
            }

            if (!catalog?.complete) {
                diagnose("DISCOVERY_INCOMPLETE");
                return report();
            }

            const matching = catalog.entries
                .filter(row => row.status === "definition-ready"
                    && ((row.definition?.detector === "native-file-tool" && selected.candidates.length)
                        || (row.definition?.detector === "partial-batch-failure" && recoveryTrigger))
                    && isReminderId(row.id)
                    && (!policy || isEligible(observedPolicy, catalog.canonicalRoot, row.id, row.definition.cooldownRuns)))
                .sort((first, second) => second.definition.priority - first.definition.priority
                    || compareText(first.id, second.id));

            if (!matching.length) return report();

            // Evaluate this detector once across the candidate set.
            // Several installed guidance bundles may use the same
            // observation, without starting more parser processes.
            let nativeTrigger = null;
            const needsNative = matching.some(row => row.definition.detector === "native-file-tool");

            for (const record of needsNative ? selected.candidates : []) {
                check();

                try {
                    const observation = await detect(record.module, { signal: combinedSignal });

                    check();

                    if (observation !== null) {
                        nativeTrigger = normalizeTrigger(observation, record);
                        break;
                    }
                } catch {
                    check();
                    diagnose("DETECTOR_FAILED");
                }
            }

            if (!nativeTrigger && !recoveryTrigger) return report();

            let guidanceReads = 0;
            const visited = new Set();

            for (const candidate of matching) {
                check();

                const trigger = candidate.definition.detector === "native-file-tool" ? nativeTrigger : recoveryTrigger;
                if (!trigger) continue;

                if (visited.has(candidate.id)) continue;
                visited.add(candidate.id);

                if (entries.length >= MAX_DELIVERED_REMINDERS || guidanceReads >= MAX_GUIDANCE_READS) {
                    limited = true;
                    break;
                }

                guidanceReads++;

                let document;

                try {
                    document = await reminders.get(candidate.id, context);
                    check();
                } catch {
                    check();
                    diagnose("GUIDANCE_UNAVAILABLE", candidate.id);
                    continue;
                }

                if (!sameInstallation(catalog, candidate, document)) {
                    diagnose("GUIDANCE_CHANGED", candidate.id);
                    continue;
                }

                const entry = Object.freeze({
                    id: document.id,
                    detector: document.definition.detector,
                    priority: document.definition.priority,
                    cooldownRuns: document.definition.cooldownRuns,
                    content: document.content,
                    bytes: document.bytes,
                    sha256: document.sha256,
                    trigger
                });

                if (Buffer.byteLength(JSON.stringify([...entries, entry]), "utf8") > MAX_SERIALIZED_ENTRY_BYTES) {
                    limited = true;
                    diagnose("GUIDANCE_BUDGET", candidate.id);
                    continue;
                }

                entries.push(entry);
            }

            check();

            if (policy && entries.length) {
                // Recheck the configured root before claiming guidance.
                // Claims are synchronous and locked; no further asynchronous
                // work occurs between a successful claim and report creation.
                if (config && config.load().roots.reminders !== catalog.root) {
                    throw new Error("Reminder location changed before delivery.");
                }
                const claimed = new Set(policy.claim(observedPolicy, catalog.canonicalRoot, entries));
                entries.splice(0, entries.length, ...entries.filter(entry => claimed.has(entry.id)));
            }

            return report();
        } catch {
            // Cancellation discards partial observations rather than
            // publishing a partially evaluated reminder batch.
            entries.length = 0;

            if (signal?.aborted) {
                diagnose("EVALUATION_CANCELLED");
            } else if (controller.signal.aborted) {
                limited = true;
                diagnose("EVALUATION_DEADLINE");
            } else {
                diagnose("EVALUATION_FAILED");
            }

            return report();
        } finally {
            clearTimeout(timer);
        }
    }

    return Object.freeze({ evaluate });
}

module.exports = {
    createReminderEngine,
    MAX_RECORDS,
    MAX_NATIVE_CANDIDATES,
    MAX_GUIDANCE_READS,
    MAX_DELIVERED_REMINDERS,
    MAX_SERIALIZED_ENTRY_BYTES,
    MAX_EVALUATION_MS,
    MAX_DIAGNOSTICS
};