const DETECTORS = Object.freeze(["native-file-tool", "partial-batch-failure"]);

const DEFAULT_PRIORITY = 50;
const DEFAULT_COOLDOWN_RUNS = 3;
const MAX_PRIORITY = 100;
const MAX_COOLDOWN_RUNS = 100;

const FIELDS = Object.freeze(["detector", "priority", "cooldownRuns"]);

class ReminderDefinitionError extends Error {
    constructor(message) {
        super(message);
        this.name = "ReminderDefinitionError";
        this.code = "INVALID_REMINDER_DEFINITION";
    }
}

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function boundedInteger(value, name, maximum) {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
        throw new ReminderDefinitionError(`${name} must be an integer between 0 and ${maximum}.`);
    }

    return value;
}

// Reminder manifests select supported application-owned detectors.
// They never specify executable extension entrypoints, shell commands
// or arbitrary regular expressions to evaluate against project data.
function validateReminderDefinition(value) {
    if (!isRecord(value)) {
        throw new ReminderDefinitionError("Reminder definition must be an object.");
    }

    for (const key of Object.keys(value)) {
        if (!FIELDS.includes(key)) {
            throw new ReminderDefinitionError(`Unknown reminder definition field: ${key}`);
        }
    }

    if (!Object.hasOwn(value, "detector") || !DETECTORS.includes(value.detector)) {
        throw new ReminderDefinitionError("Reminder requires a supported detector.");
    }

    const priority = Object.hasOwn(value, "priority")
        ? boundedInteger(value.priority, "priority", MAX_PRIORITY)
        : DEFAULT_PRIORITY;

    const cooldownRuns = Object.hasOwn(value, "cooldownRuns")
        ? boundedInteger(value.cooldownRuns, "cooldownRuns", MAX_COOLDOWN_RUNS)
        : DEFAULT_COOLDOWN_RUNS;

    return Object.freeze({ detector: value.detector, priority, cooldownRuns });
}

module.exports = {
    validateReminderDefinition, ReminderDefinitionError,
    DETECTORS, DEFAULT_PRIORITY, DEFAULT_COOLDOWN_RUNS,
    MAX_PRIORITY, MAX_COOLDOWN_RUNS
};