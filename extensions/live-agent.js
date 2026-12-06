const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const builtinAgent = require("../agent");

const DEFAULT_REFRESH_INTERVAL_MS = 10000;
const DEFAULT_PREPARATION_LIFETIME_MS = 5 * 60 * 1000;

function stalePreparation(message = "Agent preparation is no longer current. Press Run again.") {
    const error = new Error(message);

    error.code = "AGENT_PREPARATION_STALE";

    return error;
}

function supersededRefresh() {
    const error = new Error("Agent registry refresh was superseded. Retry with the current configuration.");

    error.code = "AGENT_REGISTRY_REFRESH_SUPERSEDED";

    return error;
}

function validateOwner(owner) {
    if (!owner || typeof owner !== "object") {
        throw new Error("Agent preparation requires an application-owned requesting window.");
    }
}

function validateSource(source) {
    if (typeof source !== "string") {
        throw new Error("Agent source must be text.");
    }
}

function fallbackSnapshot(error) {
    return Object.freeze({
        generation: "builtin-fallback",
        service: builtinAgent,
        toolIds: Object.freeze([]),
        bindings: Object.freeze([]),
        diagnostics: Object.freeze([]),
        warning: `Dynamic tools unavailable: ${error?.message || String(error)}`,
        assertCurrentApprovals() {
            // No dynamic capability is selected by this fallback.
        }
    });
}

function createLiveAgentRegistry({
    registry,
    now = () => performance.now(),
    refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
    preparationLifetimeMs = DEFAULT_PREPARATION_LIFETIME_MS
}) {
    if (!registry || typeof registry.build !== "function" || typeof now !== "function") {
        throw new Error("Live Agent registry requires an authorized registry builder.");
    }

    for (const value of [refreshIntervalMs, preparationLifetimeMs]) {
        if (!Number.isSafeInteger(value) || value <= 0) {
            throw new Error("Invalid live Agent registry time limit.");
        }
    }

    let epoch = 0;
    let published = null;
    let flight = null;

    // At most one pending or completed preparation per live owner.
    // Owners are main-process objects, never renderer-provided IDs.
    const preparations = new WeakMap();

    function invalidate() {
        epoch++;
        published = null;
    }

    function refresh() {
        if (flight) return flight;

        const refreshEpoch = epoch;

        // Once a fresh observation starts, no caller may continue
        // consuming the old selection as though it were current.
        published = null;

        const operation = Promise.resolve().then(async () => {
            let snapshot;

            try {
                snapshot = await registry.build();

                if (!snapshot || typeof snapshot.generation !== "string"
                    || !snapshot.generation || !snapshot.service
                    || !Array.isArray(snapshot.bindings)
                    || !Array.isArray(snapshot.toolIds)
                    || typeof snapshot.assertCurrentApprovals !== "function"
                    || !["parse", "diagnose", "run"].every(name =>
                        typeof snapshot.service[name] === "function")) {
                    throw new Error("Authorized registry builder returned an invalid snapshot.");
                }

                snapshot.assertCurrentApprovals();
            } catch (error) {
                snapshot = fallbackSnapshot(error);
            }

            if (epoch !== refreshEpoch) throw supersededRefresh();

            published = Object.freeze({ snapshot, at: now() });

            return snapshot;
        });

        flight = operation;

        function clear() {
            if (flight === operation) flight = null;
        }

        // Register both settlement paths without creating an unhandled
        // rejection through an ignored finally() promise.
        operation.then(clear, clear);

        return operation;
    }

    function getSnapshot() {
        if (flight) return flight;

        if (published && now() - published.at < refreshIntervalMs) {
            return Promise.resolve(published.snapshot);
        }

        return refresh();
    }

    function annotate(result, snapshot) {
        return {
            ...result,
            registryGeneration: snapshot.generation,
            registryWarning: snapshot.warning ?? null
        };
    }

    async function parse(source) {
        validateSource(source);

        const snapshot = await getSnapshot();

        return annotate(snapshot.service.parse(source), snapshot);
    }

    async function diagnose(source) {
        validateSource(source);

        const snapshot = await getSnapshot();

        return annotate(snapshot.service.diagnose(source), snapshot);
    }

    async function prepare(owner, source) {
        validateOwner(owner);
        validateSource(source);

        const pending = Object.freeze({ id: randomUUID(), epoch });

        // A newer preparation for this window supersedes an older one,
        // even if both are awaiting the same registry refresh.
        preparations.set(owner, pending);

        try {
            const snapshot = await refresh();

            if (preparations.get(owner) !== pending || epoch !== pending.epoch
                || published?.snapshot !== snapshot) {
                throw stalePreparation();
            }

            const parsed = snapshot.service.parse(source);
            const result = annotate(parsed, snapshot);

            if (!parsed.ok) return result;

            const ticket = Object.freeze({
                id: pending.id,
                epoch: pending.epoch,
                expiresAt: now() + preparationLifetimeMs,
                source,
                snapshot
            });

            preparations.set(owner, ticket);

            // The renderer receives descriptive metadata only. It never
            // receives the service, verifier or internal ticket object.
            const toolBindings = snapshot.bindings.map(record => ({
                id: record.id,
                root: record.root,
                directory: record.directory,
                fingerprintVersion: record.fingerprintVersion,
                fingerprint: record.fingerprint,
                revision: record.revision
            }));

            const byId = new Map(toolBindings.map(binding => [binding.id, binding]));

            // Historical invocation metadata describes the selected
            // version. It is not accepted back as execution authority.
            const modules = parsed.modules.map(module => {
                if (module.dynamicTool !== true) return module;

                const binding = byId.get(module.type);

                if (!binding) throw new Error(`Missing prepared tool binding: ${module.type}.`);

                return { ...module, dynamicBinding: { ...binding } };
            });

            return {
                ...result,
                modules,
                preparationId: ticket.id,
                toolBindings
            };
        } finally {
            if (preparations.get(owner) === pending) preparations.delete(owner);
        }
    }

    function consume(owner, { preparationId, source } = {}) {
        validateOwner(owner);
        validateSource(source);

        const ticket = preparations.get(owner);

        if (!ticket?.snapshot || typeof preparationId !== "string"
            || ticket.id !== preparationId) {
            throw stalePreparation();
        }

        // Once the correct ticket is presented, it cannot be replayed,
        // including after a source mismatch or failed consistency check.
        preparations.delete(owner);

        if (ticket.epoch !== epoch || now() >= ticket.expiresAt
            || ticket.source !== source
            || flight || !published
            || published.snapshot.generation !== ticket.snapshot.generation) {
            throw stalePreparation();
        }

        try {
            // Detect persistent trust changes from other instances
            // without accepting approval records from the renderer.
            ticket.snapshot.assertCurrentApprovals();
        } catch (error) {
            invalidate();

            throw stalePreparation(`Agent registry changed after preparation: ${error.message}`);
        }

        // Reparse the exact source against the original immutable service.
        // Never trust a module array returned by the renderer.
        const parsed = ticket.snapshot.service.parse(source);

        if (!parsed.ok) {
            throw stalePreparation("Prepared Agent source is no longer valid.");
        }

        return Object.freeze({
            snapshot: ticket.snapshot,
            parsed
        });
    }

    function discard(owner) {
        validateOwner(owner);

        return preparations.delete(owner);
    }

    return Object.freeze({
        invalidate, refresh, getSnapshot, parse, diagnose,
        prepare, consume, discard
    });
}

module.exports = {
    DEFAULT_REFRESH_INTERVAL_MS,
    DEFAULT_PREPARATION_LIFETIME_MS,
    createLiveAgentRegistry
};