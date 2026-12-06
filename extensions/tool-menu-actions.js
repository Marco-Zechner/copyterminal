const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const { captureToolSettings, buildCombinedToolRegistry } = require("./tool-catalog");
const { createToolReviewService, isRepairCandidate, prepareRepairReview } = require("./tool-review");
const { MAX_TRUST_RECORDS } = require("./tool-trust-store");

function revisionOf(record) {
    return record?.revision ?? null;
}

function sameCandidate(first, second) {
    return first?.status === "definition-ready"
        && second?.status === "definition-ready"
        && first.entry.identity === second.entry.identity
        && first.entry.directory === second.entry.directory
        && isDeepStrictEqual(first.entry.origin, second.entry.origin)
        && isDeepStrictEqual(first.entry.manifest, second.entry.manifest)
        && isDeepStrictEqual(first.definition, second.definition);
}

function staleSelection() {
    const error = new Error("Tool selection is no longer current. Refresh extensions and retry.");

    error.code = "TOOL_SELECTION_CHANGED";

    return error;
}

// The controller is owned by the main process. Review observations,
// trust records and confirmation callbacks never originate in a
// renderer request. Only opaque selection IDs cross that boundary.
//
// This controller manages approval state. It does not publish an
// executable registry or activate tools in the Agent processor.
function createToolMenuActions({
    config, store, trust, copyText, assertCanChange = () => {}
}) {
    if (!config || typeof config.load !== "function"
        || !store || typeof store.load !== "function" || typeof store.get !== "function"
        || !trust || !["inspect", "enable", "disable"].every(name =>
            typeof trust[name] === "function")
        || typeof copyText !== "function"
        || typeof assertCanChange !== "function") {
        throw new Error("Tool management requires configuration, trust and clipboard services.");
    }

    const reviewService = createToolReviewService({ trust });
    const reviews = new Map();

    let selections = new Map();
    let busy = false;

    function settingsIdentity() {
        return captureToolSettings(config);
    }

    function assertSettings(expected) {
        if (!isDeepStrictEqual(settingsIdentity(), expected)) {
            throw staleSelection();
        }
    }

    async function scan(settings) {
        const snapshot = await buildCombinedToolRegistry(settings);

        assertSettings(settings);

        return snapshot;
    }

    async function exclusive(operation) {
        if (busy) throw new Error("Another tool management operation is in progress.");

        busy = true;

        try {
            return await operation();
        } finally {
            busy = false;
        }
    }

    async function load() {
        return exclusive(async () => {
            // A failed refresh must not leave the old controls usable.
            selections = new Map();

            const settings = settingsIdentity();
            const snapshot = await scan(settings);

            const initialRecords = store.load().records;
            const verified = new Map();

            // Check every enabled approval, including installations that
            // have disappeared from discovery. Untrusted tools do not
            // require full content hashing simply to populate the Menu.
            for (const record of initialRecords) {
                if (record.state !== "enabled") continue;

                const observed = await trust.inspect(record.id);

                assertSettings(settings);

                verified.set(record.id, observed);
            }

            // Do not publish rows from an older discovery observation if
            // integrity verification took place against a changed catalog.
            const currentSnapshot = await scan(settings);

            if (!isDeepStrictEqual(snapshot, currentSnapshot)) {
                throw staleSelection();
            }

            const records = new Map(store.load().records.map(record => [record.id, record]));

            // Concurrent approval must not appear verified merely because
            // it was written to storage while the Menu was loading.
            for (const record of records.values()) {
                if (record.state !== "enabled") continue;

                const observation = verified.get(record.id);

                if (observation?.status !== "enabled"
                    || !isDeepStrictEqual(observation.record, record)) {
                    throw staleSelection();
                }
            }

            const rows = [];
            const nextSelections = new Map();

            for (const candidate of currentSnapshot.entries) {
                const { entry } = candidate;
                const id = entry.manifest?.id ?? null;

                let state = candidate.status;
                let selectionId = null;
                let canReview = false;
                let canEnable = false;
                let canDisable = false;
                let error = null;

                const record = records.get(id) ?? null;
                const observation = verified.get(id);

                if (candidate.status === "definition-ready") {
                    state = record?.state ?? "untrusted";

                    if (observation?.status === "unavailable") {
                        state = "unavailable";
                        error = observation.error;
                    }

                    if (state === "enabled"
                        && !sameCandidate(candidate, observation?.candidate)) {
                        throw staleSelection();
                    }

                    if (state !== "unavailable") {
                        selectionId = randomUUID();

                        canReview = true;
                        canEnable = state !== "enabled";
                        canDisable = state === "enabled";

                        nextSelections.set(selectionId, Object.freeze({
                            id,
                            directory: entry.directory,
                            root: entry.origin.root,
                            settings,
                            revision: revisionOf(record),
                            candidate,
                            canReview, canEnable, canDisable
                        }));
                    }
                }

                if (isRepairCandidate(candidate)) {
                    selectionId = randomUUID();
                    canReview = true;
                    nextSelections.set(selectionId, Object.freeze({
                        id, directory: entry.directory,
                        root: entry.origin.root,
                        settings, candidate, repairOnly: true,
                        canReview: true, canEnable: false, canDisable: false
                    }));
                }

                rows.push(Object.freeze({
                    id,
                    directory: entry.directory,
                    relativePath: entry.relativePath,
                    origin: entry.origin,
                    definitionStatus: candidate.status,
                    state,
                    selectionId,
                    canReview,
                    canEnable,
                    canDisable,
                    error,
                    diagnostics: candidate.diagnostics
                }));
            }

            assertSettings(settings);

            selections = nextSelections;

            return Object.freeze({
                root: currentSnapshot.root,
                canonicalRoot: currentSnapshot.canonicalRoot,
                roots: currentSnapshot.roots,
                canonicalRoots: currentSnapshot.canonicalRoots,
                status: currentSnapshot.status,
                complete: currentSnapshot.complete,
                diagnostics: currentSnapshot.diagnostics,
                rows: Object.freeze(rows)
            });
        });
    }

    function select(selectionId, capability) {
        if (typeof selectionId !== "string" || selectionId.length !== 36) {
            throw staleSelection();
        }

        const selected = selections.get(selectionId);

        if (!selected || selected[capability] !== true) {
            throw staleSelection();
        }

        assertSettings(selected.settings);
        assertCanChange();

        // Every operation consumes the displayed selection set,
        // including cancelled or failed operations. Refresh before
        // allowing another decision.
        selections = new Map();

        return selected;
    }

    function assertObservedLocation(selected, observation) {
        assertSettings(selected.settings);

        if (observation.id !== selected.id
            || observation.approval?.root !== selected.root
            || observation.approval?.directory !== selected.directory
            || !isDeepStrictEqual(selected.candidate.entry.origin, observation.candidate?.entry.origin)) {
            throw staleSelection();
        }
    }

    async function review(selectionId) {
        return exclusive(async () => {
            const selected = select(selectionId, "canReview");

            if (selected.repairOnly) {
                async function assertCurrentCandidate() {
                    const snapshot = await scan(selected.settings);
                    const current = snapshot.entries.find(item => item.entry.directory === selected.directory);

                    if (current?.entry.origin.root !== selected.root
                        || !isDeepStrictEqual(current, selected.candidate)) throw staleSelection();
                }

                await assertCurrentCandidate();

                const result = await prepareRepairReview(selected.candidate, selected.root);

                await assertCurrentCandidate();
                assertCanChange();

                if (await copyText(result.prompt) !== true) {
                    throw new Error("Unable to copy the tool Review prompt.");
                }

                // Repair observations are deliberately not approval bindings.
                return Object.freeze({ ...result, copied: true });
            }

            // Do not silently evict previously reviewed observations:
            // doing so could remove stale-version protection.
            if (!reviews.has(selected.id) && reviews.size >= MAX_TRUST_RECORDS) {
                throw new Error("Review observation limit reached.");
            }

            const result = await reviewService.prepare(selected.id);

            assertObservedLocation(selected, result.observation);
            assertCanChange();

            // The clipboard adapter must explicitly confirm success.
            // Retain a Review binding only for a successfully copied
            // prompt. A failed copy must not replace an older binding.
            const copied = await copyText(result.prompt);

            if (copied !== true) {
                throw new Error("Unable to copy the tool Review prompt.");
            }

            reviews.set(selected.id, result.observation);

            return Object.freeze({
                copied: true,
                prompt: result.prompt,
                id: selected.id,
                mode: result.mode,
                fingerprint: result.observation.approval.fingerprint
            });
        });
    }

    async function enable(selectionId) {
        return exclusive(async () => {
            const selected = select(selectionId, "canEnable");
            const observed = await trust.inspect(selected.id);

            assertObservedLocation(selected, observed);

            if (revisionOf(observed.record) !== selected.revision
                || !sameCandidate(selected.candidate, observed.candidate)) {
                throw staleSelection();
            }

            assertCanChange();

            // If Review was previously copied, preserve that exact
            // binding. Otherwise the fresh observation only binds the
            // current installation to the confirmation workflow.
            const result = await trust.enable(selected.id, {
                review: reviews.get(selected.id) ?? observed,
                expectedRevision: selected.revision
            });

            return Object.freeze({
                id: selected.id,
                cancelled: result.cancelled,
                state: result.record?.state ?? "untrusted"
            });
        });
    }

    async function disable(selectionId) {
        return exclusive(async () => {
            const selected = select(selectionId, "canDisable");

            const current = store.get(selected.id);

            if (current?.state !== "enabled"
                || current.revision !== selected.revision
                || current.root !== selected.root
                || current.directory !== selected.directory) {
                throw staleSelection();
            }

            // Revocation does not require successful content reading.
            // It is safe to remove this exact existing approval even if
            // the bundle has become unreadable since the Menu refresh.
            const record = trust.disable(selected.id, {
                expectedRevision: selected.revision
            });

            return Object.freeze({
                id: selected.id,
                state: record.state
            });
        });
    }

    return Object.freeze({ load, review, enable, disable });
}

module.exports = { createToolMenuActions };