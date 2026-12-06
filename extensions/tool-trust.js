const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual, TextDecoder } = require("node:util");

const { buildExtensionCatalog } = require("./catalog");
const { buildToolRegistrySnapshot } = require("./tool-registry");
const { fingerprintToolBundle } = require("./tool-fingerprint");
const { readVerifiedFile } = require("./file-reader");
const { validateManifest, MAX_MANIFEST_BYTES } = require("./metadata");

function sameCandidate(first, second) {
    return first?.status === "definition-ready"
        && second?.status === "definition-ready"
        && first.entry.identity === second.entry.identity
        && first.entry.directory === second.entry.directory
        && isDeepStrictEqual(first.entry.manifest, second.entry.manifest)
        && isDeepStrictEqual(first.definition, second.definition);
}

function sameApproval(first, second) {
    return !!first && !!second
        && first.id === second.id
        && first.root === second.root
        && first.directory === second.directory
        && first.fingerprintVersion === second.fingerprintVersion
        && first.fingerprint === second.fingerprint;
}

function revisionOf(record) {
    return record?.revision ?? null;
}

function revisionConflict(id) {
    const error = new Error(`Tool trust decision changed for "${id}". Refresh before retrying.`);
    error.code = "TRUST_RECORD_CHANGED";
    return error;
}

function createCheck({ signal, checkpoint } = {}) {
    return () => {
        signal?.throwIfAborted();
        checkpoint?.();
        signal?.throwIfAborted();
    };
}

function findCandidate(snapshot, id) {
    if (!snapshot.complete || snapshot.status !== "ready") return null;

    const matches = snapshot.entries.filter(candidate => candidate.entry.manifest?.id === id);

    return matches.length === 1 && matches[0].status === "definition-ready"
        ? matches[0] : null;
}

function createToolTrustService({
    config, store, confirmApproval, assertCanChange = () => {}
}) {
    if (!config || typeof config.load !== "function"
        || !store || !["load", "get", "approve", "revoke"].every(name =>
            typeof store[name] === "function")) {
        throw new Error("Tool trust service requires configuration and persistent trust storage.");
    }

    if (confirmApproval !== undefined && typeof confirmApproval !== "function") {
        throw new Error("Tool approval confirmation must be a function.");
    }

    // Only observations created by this service are eligible for optional
    // review binding. A caller cannot invent a previously reviewed version.
    const observations = new WeakSet();

    // A detected mismatch must not be forgotten simply because a lock
    // or filesystem error prevented its persistent revocation.
    const pendingInvalidations = new Map();

    function flushInvalidation(id) {
        const pending = pendingInvalidations.get(id);

        if (!pending) return;

        const current = store.get(id);

        if (revisionOf(current) !== pending.revision) {
            // A newer decision superseded this specific approval.
            pendingInvalidations.delete(id);
            return;
        }

        store.revoke(id, {
            expectedRevision: pending.revision, reason: "changed"
        });

        pendingInvalidations.delete(id);
    }

    function invalidate(record) {
        if (record?.state !== "enabled") return record;

        pendingInvalidations.set(record.id, record);

        flushInvalidation(record.id);

        return store.get(record.id);
    }

    function assertRevision(id, expected) {
        const current = store.get(id);

        if (revisionOf(current) !== expected) throw revisionConflict(id);

        return current;
    }

    function settingsIdentity() {
        const settings = config.load();

        return Object.freeze({
            root: settings.roots.tools,
            override: settings.overrides.tools
        });
    }

    function assertSettings(expected) {
        if (!isDeepStrictEqual(settingsIdentity(), expected)) {
            throw new Error("Configured tool location changed during verification. Refresh and retry.");
        }
    }

    async function scan(settings, check) {
        check();

        const catalog = await buildExtensionCatalog("tools", settings.root);

        check();

        const snapshot = await buildToolRegistrySnapshot(catalog);

        check();
        assertSettings(settings);

        return snapshot;
    }

    async function observeBundle(candidate, settings, snapshot, options, check) {
        const directory = candidate.entry.directory;

        const bundle = await fingerprintToolBundle(directory, options);

        check();

        if (bundle.directory !== directory) {
            throw new Error("Tool bundle canonical directory changed.");
        }

        // Rebuild discovery after hashing. Do not bind a new fingerprint
        // to an older manifest, definition or collision-free observation.
        const currentSnapshot = await scan(settings, check);
        const current = findCandidate(currentSnapshot, candidate.entry.manifest.id);

        if (currentSnapshot.canonicalRoot !== snapshot.canonicalRoot
            || !sameCandidate(candidate, current)) {
            throw new Error("Tool discovery or definition changed during fingerprinting.");
        }

        // Bind the normalized definition to the exact manifest bytes
        // included in this fingerprint, rather than only to its ID.
        const manifestEntry = bundle.entries.find(entry =>
            entry.path === "extension.json" && entry.type === "file");

        if (!manifestEntry) throw new Error("Fingerprinted manifest is missing.");

        const bytes = await readVerifiedFile(directory, "extension.json", MAX_MANIFEST_BYTES);

        check();

        const digest = createHash("sha256").update(bytes).digest("hex");

        if (digest !== manifestEntry.sha256 || bytes.length !== manifestEntry.size) {
            throw new Error("Tool manifest changed during verification.");
        }

        const manifest = validateManifest(JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        ), "tools");

        if (!isDeepStrictEqual(manifest, current.entry.manifest)) {
            throw new Error("Fingerprinted manifest does not match the discovered definition.");
        }

        let documentation = null;

        if (options.includeDocumentation === true) {
            const { MAX_TOOL_HELP_BYTES, renderToolHelpBytes } = require("./tool-help");
            const expectedEntry = bundle.entries.find(entry =>
                entry.path === "help.md" && entry.type === "file");

            if (!expectedEntry) throw new Error("Fingerprinted documentation is missing.");

            const helpBytes = await readVerifiedFile(directory, "help.md", MAX_TOOL_HELP_BYTES);

            check();

            documentation = renderToolHelpBytes(
                current.entry.manifest.id, current.definition, helpBytes, { expectedEntry }
            );
        }

        assertSettings(settings);

        const approval = Object.freeze({
            id: current.entry.manifest.id,
            root: currentSnapshot.canonicalRoot,
            directory: bundle.directory,
            fingerprintVersion: bundle.version,
            fingerprint: bundle.fingerprint
        });

        return { snapshot: currentSnapshot, candidate: current, bundle, approval, documentation };
    }

    function publishObservation(value) {
        const observation = Object.freeze(value);

        observations.add(observation);

        return observation;
    }

    async function inspect(id, options = {}) {
        const check = createCheck(options);

        check();
        flushInvalidation(id);

        const record = store.get(id);
        const settings = settingsIdentity();
        const snapshot = await scan(settings, check);
        const candidate = findCandidate(snapshot, id);

        assertRevision(id, revisionOf(record));

        if (!candidate) {
            // Conservative invalidation: an enabled installation whose
            // identity can no longer be established must be reapproved.
            const current = invalidate(record);

            return publishObservation({
                id, status: "unavailable", record: current,
                snapshot, candidate: null, bundle: null, approval: null,
                error: "No unique, definition-ready tool candidate is available."
            });
        }

        if (record?.state === "enabled"
            && (record.root !== snapshot.canonicalRoot
                || record.directory !== candidate.entry.directory)) {
            // Observe an installation change before any further await.
            invalidate(record);

            return inspect(id, options);
        }

        let observed;

        try {
            observed = await observeBundle(candidate, settings, snapshot, options, check);
        } catch (error) {
            // Cancellation is not evidence that a bundle changed.
            check();
            assertSettings(settings);
            assertRevision(id, revisionOf(record));

            const current = invalidate(record);

            return publishObservation({
                id, status: "unavailable", record: current,
                snapshot, candidate, bundle: null, approval: null,
                error: error.message
            });
        }

        check();
        assertSettings(settings);
        assertRevision(id, revisionOf(record));

        const current = record?.state === "enabled" && !sameApproval(record, observed.approval)
            ? invalidate(record) : record;

        return publishObservation({
            id,
            status: current?.state ?? "untrusted",
            record: current,
            ...observed,
            error: null
        });
    }

    async function enable(id, { review, signal, checkpoint, expectedRevision } = {}) {
        const options = { signal, checkpoint };
        const check = createCheck(options);

        check();
        assertCanChange();

        if (typeof confirmApproval !== "function") {
            throw new Error("Explicit user approval is not available.");
        }

        const before = await inspect(id, options);

        if (expectedRevision !== undefined
            && revisionOf(before.record) !== expectedRevision) {
            throw revisionConflict(id);
        }

        if (!before.approval) {
            throw new Error(before.error || "Tool cannot be approved.");
        }

        if (review !== undefined && (!observations.has(review)
            || review.id !== id || !sameApproval(review.approval, before.approval))) {
            throw new Error("Reviewed tool version changed or is unavailable. Refresh Review before enabling.");
        }

        if (before.status === "enabled") {
            return Object.freeze({ cancelled: false, record: before.record });
        }

        check();
        assertCanChange();

        // This callback belongs to the application, not the invocation
        // or renderer request. Only an explicit true means consent.
        const accepted = await confirmApproval(before);

        check();

        if (accepted !== true) {
            return Object.freeze({ cancelled: true, record: store.get(id) });
        }

        assertCanChange();

        const after = await inspect(id, options);

        check();
        assertCanChange();

        if (!sameApproval(before.approval, after.approval)) {
            throw new Error("Tool changed during approval. Review the current version and retry.");
        }

        if (revisionOf(before.record) !== revisionOf(after.record)) {
            throw revisionConflict(id);
        }

        const record = store.approve(after.approval, {
            expectedRevision: revisionOf(before.record)
        });

        return Object.freeze({ cancelled: false, record });
    }

    function disable(id, { expectedRevision } = {}) {
        assertCanChange();

        flushInvalidation(id);

        return store.revoke(id, {
            expectedRevision, reason: "disabled"
        });
    }

    // The expected approval must originate from the selected execution
    // snapshot. A newer approval, even with identical contents, must not
    // authorize an invocation prepared under an earlier revision.
    async function verifyAuthorization(candidate, expectedApproval, options = {}) {
        const check = createCheck(options);

        check();

        if (candidate?.status !== "definition-ready"
            || expectedApproval?.state !== "enabled"
            || expectedApproval.id !== candidate.entry.manifest?.id
            || expectedApproval.directory !== candidate.entry.directory) {
            return false;
        }

        const id = expectedApproval.id;

        flushInvalidation(id);

        if (!isDeepStrictEqual(store.get(id), expectedApproval)) return false;

        const current = await inspect(id, options);

        check();

        return current.status === "enabled"
            && sameCandidate(candidate, current.candidate)
            && sameApproval(expectedApproval, current.approval)
            && isDeepStrictEqual(current.record, expectedApproval)
            && isDeepStrictEqual(store.get(id), expectedApproval);
    }

    // Revoke only the exact approval that was observed, never a newer
    // decision for the same identity.
    function invalidateObservedApproval(expected) {
        if (expected?.state !== "enabled") {
            throw new Error("Expected an observed enabled tool approval.");
        }

        flushInvalidation(expected.id);

        const current = store.get(expected.id);

        if (!isDeepStrictEqual(current, expected)) return false;

        invalidate(current);

        return true;
    }

    return Object.freeze({
        inspect, enable, disable, verifyAuthorization, invalidateObservedApproval
    });
}

module.exports = { createToolTrustService };