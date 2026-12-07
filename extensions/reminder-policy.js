const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const { withConfigLock } = require("../config-lock");
const { MAX_COOLDOWN_RUNS } = require("./reminder-definition");

const VERSION = 1;
const MAX_POLICY_BYTES = 128 * 1024;
const MAX_DISABLED_IDS = 512;
const MAX_DELIVERY_RECORDS = 512;
const MAX_CLAIMS = 3;

const FIELDS = Object.freeze([
    "version", "enabled", "disabledIds", "revision", "run", "deliveries"
]);

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function validId(value) {
    return typeof value === "string" && value.length <= 64
        && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
}

function validRun(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function validRevision(value) {
    return value === null || (typeof value === "string"
        && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value));
}

function validCooldown(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_COOLDOWN_RUNS;
}

function compareText(first, second) {
    return first < second ? -1 : first > second ? 1 : 0;
}

function emptyPolicy() {
    return {
        version: VERSION, enabled: true, disabledIds: [],
        revision: null, run: 0, deliveries: []
    };
}

function snapshot(value) {
    if (!isRecord(value) || Object.keys(value).length !== FIELDS.length
        || FIELDS.some(field => !Object.hasOwn(value, field))
        || value.version !== VERSION || typeof value.enabled !== "boolean"
        || !validRevision(value.revision) || !validRun(value.run)
        || !Array.isArray(value.disabledIds) || value.disabledIds.length > MAX_DISABLED_IDS
        || !value.disabledIds.every(validId)
        || new Set(value.disabledIds).size !== value.disabledIds.length
        || !Array.isArray(value.deliveries) || value.deliveries.length > MAX_DELIVERY_RECORDS) {
        throw new Error("Unsupported or malformed reminder policy.");
    }

    const seen = new Set();

    const deliveries = value.deliveries.map(record => {
        if (!isRecord(record) || Object.keys(record).length !== 2
            || typeof record.key !== "string" || !/^[0-9a-f]{64}$/.test(record.key)
            || !validRun(record.run) || record.run < 1 || record.run > value.run
            || seen.has(record.key)) {
            throw new Error("Invalid reminder cooldown record.");
        }

        seen.add(record.key);

        return Object.freeze({ key: record.key, run: record.run });
    });

    deliveries.sort((first, second) => compareText(first.key, second.key));

    return Object.freeze({
        version: VERSION, enabled: value.enabled,
        disabledIds: Object.freeze([...value.disabledIds].sort(compareText)),
        revision: value.revision, run: value.run,
        deliveries: Object.freeze(deliveries)
    });
}

// The application supplies the canonical reminder catalog root.
// Project roots, script arguments and document contents are not
// persisted by the cooldown system.
function installationKey(root, id) {
    if (typeof root !== "string" || !path.isAbsolute(root) || root.includes("\0") || !validId(id)) {
        throw new Error("Invalid reminder installation identity.");
    }

    const normalized = path.resolve(root);
    const identity = process.platform === "win32" ? normalized.toLowerCase() : normalized;

    return createHash("sha256").update(JSON.stringify([identity, id])).digest("hex");
}

function isEligible(policy, root, id, cooldownRuns) {
    if (!validCooldown(cooldownRuns)) throw new Error("Invalid reminder cooldown.");
    if (!validId(id)) throw new Error("Invalid reminder ID.");

    if (!policy.enabled || policy.disabledIds.includes(id)) return false;

    const key = installationKey(root, id);
    const previous = policy.deliveries.find(record => record.key === key);

    return !previous || policy.run - previous.run > cooldownRuns;
}

function createReminderPolicy(sharedDataDirectory) {
    if (typeof sharedDataDirectory !== "string"
        || !path.isAbsolute(sharedDataDirectory) || sharedDataDirectory.includes("\0")) {
        throw new Error("Reminder policy requires an absolute shared data directory.");
    }

    const directory = path.resolve(sharedDataDirectory);
    const file = path.join(directory, "reminder-policy.json");

    function readExisting() {
        let stat;

        try {
            stat = fs.lstatSync(file);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_POLICY_BYTES) {
            throw new Error("Reminder policy must be a bounded regular file.");
        }

        const text = fs.readFileSync(file, "utf8");

        if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) {
            throw new Error("Reminder policy exceeds its byte limit.");
        }

        return text;
    }

    function decode(text) {
        return snapshot(text === null ? emptyPolicy() : JSON.parse(text));
    }

    function load() {
        return decode(readExisting());
    }

    function update(transform) {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

        return withConfigLock(file, () => {
            const original = readExisting();
            const current = decode(original);
            const change = transform(current);
            const next = snapshot(change.policy);

            const text = JSON.stringify(next, null, 2) + "\n";

            if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) {
                throw new Error("Reminder policy exceeds its byte limit.");
            }

            // Do not create a settings file for an unchanged default.
            if (JSON.stringify(current) !== JSON.stringify(next)) {
                const temporary = path.join(directory, `.reminder-policy.${randomUUID()}.tmp`);

                try {
                    fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx", mode: 0o600 });

                    if (readExisting() !== original) {
                        throw new Error("Reminder policy changed during saving. Try again.");
                    }

                    fs.renameSync(temporary, file);
                } finally {
                    fs.rmSync(temporary, { force: true });
                }
            }

            return { policy: next, claimed: change.claimed };
        });
    }

    function setGlobalEnabled(enabled) {
        if (typeof enabled !== "boolean") {
            throw new Error("Expected a boolean reminder enable setting.");
        }

        return update(current => ({
            policy: current.enabled === enabled ? current
                : { ...current, enabled, revision: randomUUID() }
        })).policy;
    }

    function setReminderEnabled(id, enabled) {
        if (!validId(id) || typeof enabled !== "boolean") {
            throw new Error("Expected a reminder ID and boolean enable setting.");
        }

        return update(current => {
            const disabled = new Set(current.disabledIds);

            if (enabled === !disabled.has(id)) return { policy: current };

            if (enabled) disabled.delete(id);
            else disabled.add(id);

            if (disabled.size > MAX_DISABLED_IDS) {
                throw new Error("Disabled reminder limit reached.");
            }

            return {
                policy: { ...current, disabledIds: [...disabled], revision: randomUUID() }
            };
        }).policy;
    }

    function beginRun() {
        return update(current => {
            if (current.run === Number.MAX_SAFE_INTEGER) {
                throw new Error("Reminder run counter exhausted.");
            }

            const run = current.run + 1;

            // Records older than every permitted cooldown cannot
            // suppress a future reminder and may be discarded.
            const deliveries = current.deliveries.filter(record =>
                run - record.run <= MAX_COOLDOWN_RUNS);

            return { policy: { ...current, run, deliveries } };
        }).policy;
    }

    // Only the application-owned evaluator calls this operation.
    // The renderer never supplies run snapshots or cooldown claims.
    //
    // Recheck policy and cooldown state under the configuration lock,
    // because another process may have delivered the same reminder
    // while this run was evaluating its candidates.
    function claim(observed, root, candidates) {
        if (!observed || !validRun(observed.run) || observed.run < 1
            || !validRevision(observed.revision)
            || !Array.isArray(candidates) || candidates.length > MAX_CLAIMS
            || !candidates.every(candidate => isRecord(candidate)
                && validId(candidate.id) && validCooldown(candidate.cooldownRuns))
            || new Set(candidates.map(candidate => candidate.id)).size !== candidates.length) {
            throw new Error("Invalid reminder delivery claim.");
        }

        const keys = candidates.map(candidate => installationKey(root, candidate.id));

        const result = update(current => {
            if (observed.run > current.run) {
                throw new Error("Reminder claim refers to an unknown run.");
            }

            // Any intervening settings change invalidates a prepared
            // advisory delivery, including a disable followed by enable.
            if (!current.enabled || current.revision !== observed.revision) {
                return { policy: current, claimed: [] };
            }

            const deliveries = new Map(current.deliveries.map(record => [record.key, record.run]));
            const claimed = [];

            for (let i = 0; i < candidates.length; i++) {
                const candidate = candidates[i];
                const key = keys[i];

                if (current.disabledIds.includes(candidate.id)) continue;

                const previous = deliveries.get(key);

                // Also rejects duplicate claims and older evaluations
                // completing after a newer run already delivered.
                if (previous !== undefined && observed.run - previous <= candidate.cooldownRuns) {
                    continue;
                }

                if (current.run - observed.run > MAX_COOLDOWN_RUNS) continue;

                deliveries.set(key, observed.run);
                claimed.push(candidate.id);
            }

            if (deliveries.size > MAX_DELIVERY_RECORDS) {
                throw new Error("Reminder cooldown record limit reached.");
            }

            return {
                policy: {
                    ...current,
                    deliveries: [...deliveries].map(([key, run]) => ({ key, run }))
                },
                claimed
            };
        });

        return Object.freeze(result.claimed);
    }

    return Object.freeze({ load, setGlobalEnabled, setReminderEnabled, beginRun, claim });
}

module.exports = {
    createReminderPolicy, installationKey, isEligible,
    MAX_POLICY_BYTES, MAX_DISABLED_IDS, MAX_DELIVERY_RECORDS, MAX_CLAIMS
};