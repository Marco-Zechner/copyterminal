const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");

const { withConfigLock } = require("../config-lock");
const { MAX_ID_LENGTH } = require("./metadata");
const { isReservedToolId } = require("./tool-names");
const { FINGERPRINT_VERSION } = require("./tool-fingerprint");

const TRUST_VERSION = 1;
const MAX_TRUST_BYTES = 1024 * 1024;
const MAX_TRUST_RECORDS = 1000;
const MAX_PATH_LENGTH = 32768;

const STATES = Object.freeze(["enabled", "disabled", "changed"]);
const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const REVISION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

const APPROVAL_FIELDS = Object.freeze([
    "id", "root", "directory", "fingerprintVersion", "fingerprint"
]);

const RECORD_FIELDS = Object.freeze([
    ...APPROVAL_FIELDS, "state", "revision"
]);

function hasExactFields(value, fields) {
    return value !== null && typeof value === "object"
        && [Object.prototype, null].includes(Object.getPrototypeOf(value))
        && Object.keys(value).length === fields.length
        && fields.every(field => Object.hasOwn(value, field));
}

function validateId(id) {
    if (typeof id !== "string" || id.length > MAX_ID_LENGTH
        || !ID_PATTERN.test(id) || isReservedToolId(id)) {
        throw new Error("Invalid or reserved tool trust ID.");
    }

    return id;
}

function validateAbsolutePath(value) {
    if (typeof value !== "string" || !value.length
        || value.length > MAX_PATH_LENGTH || value.includes("\0")
        || !path.isAbsolute(value) || path.resolve(value) !== value) {
        throw new Error("Trust records require normalized absolute paths.");
    }

    return value;
}

function validateLocation(root, directory) {
    validateAbsolutePath(root);
    validateAbsolutePath(directory);

    const relative = path.relative(root, directory);

    if (relative === ".." || relative.startsWith(`..${path.sep}`)
        || path.isAbsolute(relative)) {
        throw new Error("Tool trust directory is outside its extension root.");
    }
}

function validateFingerprint(version, fingerprint) {
    if (version !== FINGERPRINT_VERSION || typeof fingerprint !== "string"
        || !FINGERPRINT_PATTERN.test(fingerprint)) {
        throw new Error("Invalid or unsupported approved fingerprint.");
    }
}

function validateExpectedRevision(revision) {
    if (revision !== null && (typeof revision !== "string"
        || !REVISION_PATTERN.test(revision))) {
        throw new Error("An explicit expected trust revision or null is required.");
    }
}

function validateApproval(value) {
    if (!hasExactFields(value, APPROVAL_FIELDS)) {
        throw new Error("Invalid tool approval record.");
    }

    validateId(value.id);
    validateLocation(value.root, value.directory);
    validateFingerprint(value.fingerprintVersion, value.fingerprint);

    return Object.freeze({
        id: value.id,
        root: value.root,
        directory: value.directory,
        fingerprintVersion: value.fingerprintVersion,
        fingerprint: value.fingerprint
    });
}

function validateRecord(value) {
    if (!hasExactFields(value, RECORD_FIELDS)) {
        throw new Error("Invalid tool trust record.");
    }

    validateId(value.id);
    validateLocation(value.root, value.directory);

    if (!STATES.includes(value.state)
        || typeof value.revision !== "string" || !REVISION_PATTERN.test(value.revision)) {
        throw new Error("Invalid tool trust state or revision.");
    }

    if (value.state === "enabled") {
        validateFingerprint(value.fingerprintVersion, value.fingerprint);
    } else if (value.fingerprint !== null || value.fingerprintVersion !== null) {
        throw new Error("Revoked trust records must not retain an approved fingerprint.");
    }

    return Object.freeze({
        id: value.id,
        root: value.root,
        directory: value.directory,
        fingerprintVersion: value.fingerprintVersion,
        fingerprint: value.fingerprint,
        state: value.state,
        revision: value.revision
    });
}

function compareRecords(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function snapshot(records) {
    return Object.freeze({
        version: TRUST_VERSION,
        records: Object.freeze([...records].sort(compareRecords))
    });
}

function decode(bytes) {
    if (bytes === null) return snapshot([]);

    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const value = JSON.parse(text);

        if (!hasExactFields(value, ["version", "records"])
            || value.version !== TRUST_VERSION
            || !Array.isArray(value.records)
            || value.records.length > MAX_TRUST_RECORDS) {
            throw new Error("Unsupported or malformed trust configuration.");
        }

        const records = value.records.map(validateRecord);
        const ids = new Set();

        for (const record of records) {
            if (ids.has(record.id)) {
                throw new Error(`Duplicate tool trust identity: ${record.id}.`);
            }

            ids.add(record.id);
        }

        return snapshot(records);
    } catch (error) {
        throw new Error(`Invalid tool-trust.json: ${error.message}`, { cause: error });
    }
}

function sameFileState(a, b, normalizeWindowsDevice = false) {
    const sameDevice = a.dev === b.dev
        || (normalizeWindowsDevice && process.platform === "win32" && a.dev === 0n);

    return sameDevice && a.ino === b.ino
        && a.mode === b.mode && a.size === b.size
        && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
        && a.birthtimeNs === b.birthtimeNs;
}

function assertTrustFile(info) {
    if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("Tool trust configuration must be a regular file.");
    }

    if (info.size > BigInt(MAX_TRUST_BYTES)) {
        throw new Error("Tool trust configuration exceeds its byte limit.");
    }
}

function readExisting(file) {
    let initial;

    try {
        initial = fs.lstatSync(file, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT") return null;

        throw error;
    }

    assertTrustFile(initial);

    const flags = fs.constants.O_RDONLY
        | (fs.constants.O_NOFOLLOW || 0)
        | (fs.constants.O_NONBLOCK || 0);

    const descriptor = fs.openSync(file, flags);

    try {
        const opened = fs.fstatSync(descriptor, { bigint: true });

        assertTrustFile(opened);

        if (!sameFileState(initial, opened, true)) {
            throw new Error("Tool trust configuration changed before reading.");
        }

        // Bound memory use even if the configuration grows after stat.
        const buffer = Buffer.alloc(Number(opened.size) + 1);

        let length = 0;

        while (length < buffer.length) {
            const count = fs.readSync(descriptor, buffer, length, buffer.length - length, length);

            if (count === 0) break;

            length += count;
        }

        const after = fs.fstatSync(descriptor, { bigint: true });
        const current = fs.lstatSync(file, { bigint: true });

        assertTrustFile(after);
        assertTrustFile(current);

        if (length > MAX_TRUST_BYTES || BigInt(length) !== opened.size
            || !sameFileState(opened, after)
            || !sameFileState(initial, current)) {
            throw new Error("Tool trust configuration changed during reading.");
        }

        return buffer.subarray(0, length);
    } finally {
        fs.closeSync(descriptor);
    }
}

function sameContents(a, b) {
    return a === null || b === null ? a === b : a.equals(b);
}

function revisionConflict(id) {
    const error = new Error(`Tool trust decision changed for "${id}". Refresh before retrying.`);

    error.code = "TRUST_RECORD_CHANGED";

    return error;
}

// Internal persistence interface only. This module does not establish
// user consent, inspect implementations, or authorize execution.
//
// The approval service must supply a freshly verified bundle identity
// after explicit user confirmation. Never expose approve() through an
// Agent tool or an unrestricted renderer IPC endpoint.
function createToolTrustStore(sharedDataDirectory) {
    if (typeof sharedDataDirectory !== "string" || !sharedDataDirectory.length
        || sharedDataDirectory.includes("\0") || !path.isAbsolute(sharedDataDirectory)) {
        throw new Error("Tool trust storage requires an absolute shared data directory.");
    }

    const dataDirectory = path.resolve(sharedDataDirectory);
    const file = path.join(dataDirectory, "tool-trust.json");

    function load() {
        return decode(readExisting(file));
    }

    function get(id) {
        validateId(id);

        return load().records.find(record => record.id === id) ?? null;
    }

    function update(id, expectedRevision, transition) {
        validateId(id);
        validateExpectedRevision(expectedRevision);

        fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });

        // All operations inside withConfigLock are synchronous.
        // Never hold this lock across discovery, fingerprinting or UI.
        return withConfigLock(file, () => {
            const original = readExisting(file);
            const current = decode(original);
            const records = new Map(current.records.map(record => [record.id, record]));
            const previous = records.get(id) ?? null;

            if ((previous?.revision ?? null) !== expectedRevision) {
                throw revisionConflict(id);
            }

            const next = transition(previous);

            if (next === previous) return previous;

            const validated = validateRecord(next);

            if (validated.id !== id) {
                throw new Error("Trust transition cannot change the tool identity.");
            }

            records.set(id, validated);

            if (records.size > MAX_TRUST_RECORDS) {
                throw new Error("Tool trust record limit exceeded.");
            }

            const text = JSON.stringify(snapshot(records.values()), null, 4) + "\n";
            const bytes = Buffer.from(text, "utf8");

            if (bytes.length > MAX_TRUST_BYTES) {
                throw new Error("Tool trust configuration exceeds its byte limit.");
            }

            const temporary = path.join(dataDirectory, `.tool-trust.${randomUUID()}.tmp`);

            try {
                fs.writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });

                if (!sameContents(readExisting(file), original)) {
                    throw new Error("Tool trust configuration changed during saving. Try again.");
                }

                fs.renameSync(temporary, file);
            } finally {
                fs.rmSync(temporary, { force: true });
            }

            return validated;
        });
    }

    function approve(approval, { expectedRevision } = {}) {
        const validated = validateApproval(approval);

        return update(validated.id, expectedRevision, () => ({
            ...validated,
            state: "enabled",
            revision: randomUUID()
        }));
    }

    function revoke(id, { expectedRevision, reason } = {}) {
        if (!["disabled", "changed"].includes(reason)) {
            throw new Error("Invalid tool trust revocation reason.");
        }

        return update(id, expectedRevision, previous => {
            if (!previous || previous.state === reason) return previous;

            // Integrity invalidation only applies to an existing approval.
            // It must not turn a manually disabled tool into a changed one.
            if (reason === "changed" && previous.state !== "enabled") return previous;

            return {
                ...previous,
                fingerprintVersion: null,
                fingerprint: null,
                state: reason,
                revision: randomUUID()
            };
        });
    }

    return Object.freeze({ load, get, approve, revoke });
}

module.exports = {
    TRUST_VERSION,
    MAX_TRUST_BYTES,
    MAX_TRUST_RECORDS,
    createToolTrustStore
};