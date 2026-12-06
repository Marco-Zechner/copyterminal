const { runDynamicTool } = require("./tool-runtime");
const { isReservedToolId } = require("./tool-names");
const { failure } = require("../agent/tools/tool-result");
const { toolCall } = require("../agent/tools/file-utils");

async function awaitAuthorization(candidate, verifyAuthorization, context) {
    const { signal } = context;

    signal?.throwIfAborted();

    if (!signal) return verifyAuthorization(candidate, context);

    let abort;

    const cancellation = new Promise((_, reject) => {
        abort = () => reject(signal.reason ?? new Error("Dynamic tool authorization cancelled."));
        signal.addEventListener("abort", abort, { once: true });
    });

    try {
        // Attach rejection handlers to the verification promise before
        // invoking the verifier. Late rejection after cancellation must
        // not become an unhandled rejection.
        const verification = Promise.resolve().then(() => {
            signal.throwIfAborted();

            return verifyAuthorization(candidate, context);
        });

        return await Promise.race([verification, cancellation]);
    } finally {
        signal.removeEventListener("abort", abort);
    }
}

function createAdapter(candidate, verifyAuthorization, stageExecution) {
    const id = candidate.entry.manifest.id;

    async function run(invocation, context) {
        try {
            if (!invocation || typeof invocation !== "object"
                || !Object.hasOwn(invocation, "args")
                || !Object.hasOwn(invocation, "payload")) {
                throw new Error("Invalid dynamic tool invocation.");
            }

            if (!context || typeof context.onOutput !== "function") {
                throw new Error("Dynamic tool requires an execution output callback.");
            }

            context.onOutput(toolCall(id), { kind: "structural" });

            if (context.signal?.aborted) {
                return failure("Dynamic tool was cancelled before starting.");
            }

            context.checkpoint?.();

            // Authorization belongs to the caller's trust service, not
            // to discovery, metadata validation or this adapter.
            const authorized = await awaitAuthorization(candidate, verifyAuthorization, Object.freeze({
                cwd: context.cwd,
                signal: context.signal
            }));

            if (context.signal?.aborted) {
                return failure("Dynamic tool was cancelled before starting.");
            }

            context.checkpoint?.();

            if (authorized !== true) {
                return failure(`Dynamic tool "${id}" is not authorized for execution.`);
            }

            const runtimeContext = {
                cwd: context.cwd,
                signal: context.signal,
                onOutput: context.onOutput,
                onTestOutput: context.onTestOutput
            };

            if (!stageExecution) {
                // Internal low-level runtime test composition.
                return await runDynamicTool(candidate.entry, invocation.args, invocation.payload, runtimeContext);
            }

            const staged = await stageExecution(candidate, Object.freeze({
                cwd: context.cwd,
                signal: context.signal,
                checkpoint: context.checkpoint
            }));

            try {
                context.signal?.throwIfAborted();
                context.checkpoint?.();

                const entry = Object.freeze({ ...candidate.entry, directory: staged.directory });

                return await runDynamicTool(entry, invocation.args, invocation.payload, runtimeContext);
            } finally {
                await staged.release();
            }
        } catch (error) {
            return failure(error);
        }
    }

    return Object.freeze({ run });
}

// Internal adapter construction only. Selecting candidates is not approval.
// The authorization callback must verify the selected candidate against
// current trust state and bundle identity on every invocation.
//
// Production callers must not substitute a permissive callback.
// Production supplies verified execution staging for every selected tool.
function createToolExecutionAdapters(snapshot, { toolIds, verifyAuthorization, stageExecution } = {}) {
    if (!snapshot || !Array.isArray(snapshot.entries)
        || typeof snapshot.complete !== "boolean") {
        throw new Error("Expected a validated tool registry snapshot.");
    }

    if (snapshot.platform !== process.platform) {
        throw new Error("Tool registry snapshot does not match the execution platform.");
    }

    if (!Array.isArray(toolIds) || toolIds.some(id => typeof id !== "string")) {
        throw new Error("Dynamic execution requires an explicit list of selected tool IDs.");
    }

    if (typeof verifyAuthorization !== "function") {
        throw new Error("Dynamic execution requires an authorization verifier.");
    }

    if (stageExecution !== undefined && typeof stageExecution !== "function") {
        throw new Error("Dynamic execution staging must be a function.");
    }

    if (new Set(toolIds).size !== toolIds.length) {
        throw new Error("Duplicate selected dynamic tool ID.");
    }

    if (!snapshot.complete && toolIds.length) {
        throw new Error("Cannot select dynamic tools from an incomplete registry.");
    }

    const definitions = new Map();
    const tools = Object.create(null);

    for (const id of toolIds) {
        if (isReservedToolId(id)) {
            throw new Error(`Reserved dynamic tool ID: ${id}`);
        }

        const matching = snapshot.entries.filter(item => item.entry.manifest?.id === id);

        if (matching.length !== 1) {
            throw new Error(`Dynamic tool "${id}" does not identify a unique candidate.`);
        }

        const candidate = matching[0];

        if (candidate.status !== "definition-ready" || !candidate.definition
            || candidate.entry.status !== "metadata-ready") {
            throw new Error(`Dynamic tool "${id}" is not ready for execution.`);
        }

        definitions.set(id, candidate.definition);
        tools[id] = createAdapter(candidate, verifyAuthorization, stageExecution);
    }

    return Object.freeze({
        getDefinitions: () => new Map(definitions),
        tools: Object.freeze(tools)
    });
}

module.exports = { createToolExecutionAdapters };