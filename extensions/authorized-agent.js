const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const agent = require("../agent");
const { buildExtensionCatalog } = require("./catalog");
const { buildToolRegistrySnapshot } = require("./tool-registry");

function createAuthorizedAgentRegistry({ config, store, trust }) {
    if (!config || typeof config.load !== "function"
        || !store || typeof store.load !== "function"
        || !trust || typeof trust.inspect !== "function"
        || typeof trust.verifyAuthorization !== "function") {
        throw new Error("Authorized Agent registry requires configuration and the current trust service.");
    }

    function settingsIdentity() {
        const settings = config.load();

        return Object.freeze({
            root: settings.roots.tools,
            override: settings.overrides.tools
        });
    }

    function enabledRecords() {
        return store.load().records.filter(record => record.state === "enabled");
    }

    function assertSettings(expected) {
        if (!isDeepStrictEqual(settingsIdentity(), expected)) {
            throw new Error("Configured tool location changed during Agent registry construction.");
        }
    }

    // Build an immutable selection. This is deliberately separate from
    // publishing it to the current application's parser or Run handler.
    async function build({ signal, checkpoint } = {}) {
        function check() {
            signal?.throwIfAborted();
            checkpoint?.();
            signal?.throwIfAborted();
        }

        check();

        const settings = settingsIdentity();
        const initial = enabledRecords();
        const selected = new Map();
        const documentation = new Map();
        const diagnostics = [];
        let documentationBytes = 0;

        for (const record of initial) {
            check();

            const observation = await trust.inspect(record.id, {
                signal, checkpoint, includeDocumentation: true
            });

            check();
            assertSettings(settings);

            if (observation.status !== "enabled") {
                diagnostics.push(Object.freeze({
                    id: record.id,
                    status: observation.status,
                    message: observation.error || "Tool approval is no longer valid."
                }));

                continue;
            }

            if (!isDeepStrictEqual(observation.record, record)
                || typeof observation.documentation !== "string") {
                throw new Error(`Tool approval changed during Agent registry construction: ${record.id}.`);
            }

            documentationBytes += Buffer.byteLength(observation.documentation, "utf8");

            if (documentationBytes > require("./tool-help").MAX_DOCUMENTATION_BYTES) {
                throw new Error("Selected tool documentation exceeds the aggregate byte limit.");
            }

            // Do not retain every bundle's complete file inventory in the
            // executable registry. Only the verified binding and schema
            // are needed by its invocation verifier.
            selected.set(record.id, Object.freeze({
                candidate: observation.candidate,
                record: observation.record,
                approval: observation.approval
            }));
            documentation.set(record.id, observation.documentation);
        }

        const catalog = await buildExtensionCatalog("tools", settings.root);

        check();

        const snapshot = await buildToolRegistrySnapshot(catalog);

        check();
        assertSettings(settings);

        for (const [id, observation] of selected) {
            const matching = snapshot.entries.filter(candidate => candidate.entry.manifest?.id === id);

            if (!snapshot.complete || snapshot.status !== "ready"
                || matching.length !== 1
                || snapshot.canonicalRoot !== observation.approval.root
                || !isDeepStrictEqual(matching[0], observation.candidate)) {
                throw new Error(`Tool discovery changed during Agent registry construction: ${id}.`);
            }
        }

        const bindings = Object.freeze([...selected.values()].map(item => item.record));

        function assertCurrentApprovals() {
            assertSettings(settings);

            if (!isDeepStrictEqual(enabledRecords(), bindings)) {
                throw new Error("Tool approvals changed during Agent registry construction.");
            }
        }

        assertCurrentApprovals();

        const toolIds = Object.freeze([...selected.keys()]);

        const service = await agent.createWithDynamicTools(snapshot, {
            toolIds, signal, checkpoint,
            observedDocumentation: documentation,

            async verifyAuthorization(candidate, context) {
                const expected = selected.get(candidate.entry.manifest.id);

                if (!expected || !isDeepStrictEqual(candidate, expected.candidate)) return false;

                return trust.verifyAuthorization(candidate, expected.record, context);
            },

            async stageExecution(candidate, context) {
                const { SOURCE_CHANGED, stageApprovedToolBundle } = require("./tool-stage");
                const expected = selected.get(candidate.entry.manifest.id);

                if (!expected || !isDeepStrictEqual(candidate, expected.candidate)) {
                    throw new Error("No matching approved execution binding.");
                }

                let staged;

                try {
                    staged = await stageApprovedToolBundle(expected.record, context);
                } catch (error) {
                    if (error.code === SOURCE_CHANGED
                        || error instanceof AggregateError && error.errors.some(item => item.code === SOURCE_CHANGED)) {
                        trust.invalidateObservedApproval(expected.record);
                    }

                    throw error;
                }

                try {
                    if (!await trust.verifyAuthorization(candidate, expected.record, context)) {
                        throw new Error(`Dynamic tool "${expected.record.id}" is not authorized for execution.`);
                    }

                    return staged;
                } catch (error) {
                    await staged.release();

                    throw error;
                }
            }
        });

        check();
        assertCurrentApprovals();

        // Identical approval selections have the same generation,
        // independent of when the snapshot was constructed. Revocation
        // and reapproval change the revision, hence the generation.
        const generation = createHash("sha256").update(JSON.stringify([
            "copyterminal-authorized-agent-v1", process.platform, settings, bindings
        ])).digest("hex");

        return Object.freeze({
            generation,
            service,
            toolIds,
            bindings,
            assertCurrentApprovals,
            diagnostics: Object.freeze(diagnostics)
        });
    }

    return Object.freeze({ build });
}

module.exports = { createAuthorizedAgentRegistry };