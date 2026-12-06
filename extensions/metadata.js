const {
    ExtensionFileError, verifyDirectory, inspectRegularFile, readVerifiedFile
} = require("./file-reader");
const path = require("node:path");
const { TextDecoder } = require("node:util");

const { EXTENSION_KINDS } = require("./config");
const { MANIFEST_NAME } = require("./discovery");

const MANIFEST_VERSION = 1;
const MAX_MANIFEST_BYTES = 65536;
const MAX_ID_LENGTH = 64;
const MAX_DEFINITION_DEPTH = 16;
const MAX_DEFINITION_NODES = 4096;

const REQUIRED_DOCUMENTS = Object.freeze({
    tools: Object.freeze(["help.md"]),
    skills: Object.freeze(["LOD2.md", "LOD1.md", "LOD0.md"]),
    reminders: Object.freeze(["reminder.md"])
});

const MANIFEST_FIELDS = Object.freeze(["version", "kind", "id", "definition"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

class MetadataError extends Error {
    constructor(code, message, file = MANIFEST_NAME) {
        super(message);
        this.code = code;
        this.file = file;
    }
}

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function freezeDefinition(definition) {
    let nodes = 0;

    function visit(value, depth) {
        if (++nodes > MAX_DEFINITION_NODES) {
            throw new MetadataError("DEFINITION_LIMIT", "Extension definition contains too many values.");
        }

        if (depth > MAX_DEFINITION_DEPTH) {
            throw new MetadataError("DEFINITION_LIMIT", "Extension definition is nested too deeply.");
        }

        if (value === null || typeof value === "string" || typeof value === "boolean") {
            return value;
        }

        if (typeof value === "number" && Number.isFinite(value)) {
            return value;
        }

        if (Array.isArray(value)) {
            return Object.freeze(value.map(item => visit(item, depth + 1)));
        }

        if (!isRecord(value)) {
            throw new MetadataError("INVALID_DEFINITION", "Extension definition must contain only JSON values.");
        }

        const result = {};

        for (const [key, child] of Object.entries(value)) {
            if (FORBIDDEN_KEYS.has(key)) {
                throw new MetadataError("INVALID_DEFINITION", `Unsupported definition key: ${key}`);
            }

            result[key] = visit(child, depth + 1);
        }

        return Object.freeze(result);
    }

    return visit(definition, 0);
}

function validateManifest(value, expectedKind) {
    if (!EXTENSION_KINDS.includes(expectedKind)) {
        throw new Error(`Unknown extension kind: ${expectedKind}`);
    }

    if (!isRecord(value)) {
        throw new MetadataError("INVALID_MANIFEST", "Extension manifest must be a JSON object.");
    }

    for (const field of Object.keys(value)) {
        if (!MANIFEST_FIELDS.includes(field)) {
            throw new MetadataError("UNKNOWN_FIELD", `Unknown manifest field: ${field}`);
        }
    }

    for (const field of MANIFEST_FIELDS) {
        if (!Object.hasOwn(value, field)) {
            throw new MetadataError("MISSING_FIELD", `Missing manifest field: ${field}`);
        }
    }

    if (value.version !== MANIFEST_VERSION) {
        throw new MetadataError("UNSUPPORTED_VERSION", "Unsupported extension manifest version.");
    }

    if (value.kind !== expectedKind) {
        throw new MetadataError("KIND_MISMATCH", `Expected extension kind ${expectedKind}.`);
    }

    if (typeof value.id !== "string" || value.id.length > MAX_ID_LENGTH
        || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value.id)) {
        throw new MetadataError("INVALID_ID",
            "Extension ID must use lowercase ASCII letters, digits and single hyphens, beginning with a letter.");
    }

    if (!isRecord(value.definition)) {
        throw new MetadataError("INVALID_DEFINITION", "Extension definition must be a JSON object.");
    }

    return Object.freeze({
        version: MANIFEST_VERSION,
        kind: expectedKind,
        id: value.id,
        definition: freezeDefinition(value.definition)
    });
}

async function readManifest(directory) {
    let contents;

    try {
        contents = await readVerifiedFile(directory, MANIFEST_NAME, MAX_MANIFEST_BYTES);
    } catch (error) {
        if (error instanceof ExtensionFileError && error.code === "FILE_TOO_LARGE") {
            throw new MetadataError("MANIFEST_TOO_LARGE", "Extension manifest exceeds its byte limit.");
        }

        throw error;
    }

    let text;

    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
    } catch {
        throw new MetadataError("INVALID_ENCODING", "Extension manifest must contain valid UTF-8.");
    }

    try {
        return JSON.parse(text);
    } catch {
        throw new MetadataError("INVALID_JSON", "Extension manifest contains invalid JSON.");
    }
}

async function validateExtensionCandidate(candidate) {
    if (!isRecord(candidate) || !EXTENSION_KINDS.includes(candidate.kind)
        || typeof candidate.directory !== "string" || candidate.directory.includes("\0")
        || !path.isAbsolute(candidate.directory) || typeof candidate.relativePath !== "string"
        || candidate.manifestPath !== path.join(candidate.directory, MANIFEST_NAME)
        || typeof candidate.regularManifest !== "boolean") {
        throw new Error("Expected an extension candidate from discovery.");
    }

    const { kind, directory, relativePath } = candidate;

    function result(status, manifest = null, documents = [], diagnostics = []) {
        return Object.freeze({
            kind, directory, relativePath, status, manifest,
            documents: Object.freeze(documents.slice()),
            diagnostics: Object.freeze(diagnostics.map(item => Object.freeze(item)))
        });
    }

    try {
        if (!candidate.regularManifest) {
            throw new MetadataError("INVALID_MANIFEST_ENTRY", "Discovered manifest is not a regular file.");
        }

        await verifyDirectory(directory);

        const manifest = validateManifest(await readManifest(directory), kind);
        const documents = REQUIRED_DOCUMENTS[kind];

        // Verify presence and file type only. In particular, do not load LOD0
        // or LOD1 skill contents during common metadata validation.
        for (const filename of documents) {
            await inspectRegularFile(directory, filename);
        }

        await verifyDirectory(directory);

        return result("metadata-ready", manifest, documents);
    } catch (error) {
        const diagnostic = error instanceof MetadataError || error instanceof ExtensionFileError
            ? { code: error.code, file: error.file ?? MANIFEST_NAME, message: error.message }
            : { code: "METADATA_READ_FAILED", file: MANIFEST_NAME, message: error.message };

        return result("invalid", null, [], [diagnostic]);
    }
}

module.exports = {
    MANIFEST_VERSION,
    MAX_MANIFEST_BYTES,
    MAX_ID_LENGTH,
    MAX_DEFINITION_DEPTH,
    MAX_DEFINITION_NODES,
    REQUIRED_DOCUMENTS,
    validateManifest,
    validateExtensionCandidate
};