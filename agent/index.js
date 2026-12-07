const textProcessor = require("./modules/text/processor");
const parser = require("./parser");
const { diagnoseAgent } = require("./diagnostics");

const registry = require("./tools/registry");
const { createToolExecutionAdapters } = require("../extensions/tool-execution");
const { createToolHelpSnapshot } = require("../extensions/tool-help");
const { createReminderEngine } = require("../extensions/reminder-engine");

const tools = Object.freeze(Object.fromEntries(
    registry.toolNames.map(name => [name, require(`./tools/${name}`)])
));

const toolNames = new Set(registry.toolNames);

function createService({ definitions = new Map(), selectedTools = tools } = {}) {
    const schemas = new Map(definitions);
    const serviceTools = Object.freeze({ ...selectedTools });

    function parse(input) {
        return parser.parse(input, toolNames, schemas);
    }

    function diagnose(input) {
        return diagnoseAgent(input, { definitions: schemas });
    }

    function run({ input, cwd, appVersion, appStartedAt, runtimeInfo, onOutput, onExit, getGitTracking, rootAuthorization, prepareGitTracking, onInputReady, onFileRegistered, extensionConfig, nativeInteraction = false }) {
        const parsed = parse(input);

        if (!parsed.ok) return parsed;

        const executionTools = Object.freeze({
            ...serviceTools,
            extensions: tools.extensions.create(extensionConfig)
        });

        return textProcessor.run({
            input: parsed.modules, cwd, tools: executionTools, appVersion, appStartedAt,
            runtimeInfo, onOutput, onExit, getGitTracking, rootAuthorization,
            prepareGitTracking, onInputReady, onFileRegistered, nativeInteraction,
            evaluateReminders: extensionConfig ? (records, context) =>
                createReminderEngine({ config: extensionConfig }).evaluate(records, context) : undefined
        });
    }

    return Object.freeze({
        parse, diagnose, run, stop: textProcessor.stop,
        getExecutionSnapshot: textProcessor.getExecutionSnapshot,
        requestSkip: textProcessor.requestSkip
    });
}

// Internal composition interface. A selected tool is not necessarily
// authorized: every adapter invokes the supplied authorization verifier.
//
// The production authorized registry supplies verified documentation,
// persistent approval checks and verified execution staging.
async function createWithDynamicTools(snapshot, { toolIds, verifyAuthorization, stageExecution, checkpoint, signal, observedDocumentation } = {}) {
    if (!Array.isArray(toolIds)) {
        throw new TypeError("Dynamic Agent service requires explicit selected tool IDs.");
    }

    const selectedIds = Object.freeze([...toolIds]);

    function check() {
        signal?.throwIfAborted();
        checkpoint?.();
        signal?.throwIfAborted();
    }

    check();

    const adapters = createToolExecutionAdapters(snapshot, {
        toolIds: selectedIds, verifyAuthorization, stageExecution
    });

    let documentation;

    if (observedDocumentation === undefined) {
        documentation = await createToolHelpSnapshot(snapshot, {
            toolIds: selectedIds, checkpoint, signal
        });
    } else {
        // Internal composition only: production passes documentation
        // retained from the approved fingerprint observations.
        if (!(observedDocumentation instanceof Map)) {
            throw new Error("Expected retained tool documentation Map.");
        }

        documentation = new Map(observedDocumentation);

        const { MAX_DOCUMENTATION_BYTES } = require("../extensions/tool-help");
        let totalBytes = 0;

        for (const [id, content] of documentation) {
            check();

            if (!selectedIds.includes(id) || typeof content !== "string"
                || !content.trim() || content.includes("\0")) {
                throw new Error("Invalid retained tool documentation.");
            }

            totalBytes += Buffer.byteLength(content, "utf8");

            if (totalBytes > MAX_DOCUMENTATION_BYTES) {
                throw new Error("Selected tool documentation exceeds the aggregate byte limit.");
            }
        }
    }

    check();

    const definitions = adapters.getDefinitions();

    // All consumers must observe the same selected registry.
    if (documentation.size !== definitions.size
        || [...definitions.keys()].some(id => !documentation.has(id))) {
        throw new Error("Dynamic Agent documentation and execution selections differ.");
    }

    const selectedTools = Object.freeze({
        ...tools,
        ...adapters.tools,
        help: tools.help.create({ dynamicDocumentation: documentation })
    });

    return createService({ definitions, selectedTools });
}

// The default service contains built-ins only. Production selects a
// verified dynamic service through the application-owned authorized registry.
module.exports = {
    ...createService(),
    createWithDynamicTools
};
