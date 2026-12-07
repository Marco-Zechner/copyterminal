const { createHash } = require("node:crypto");
const { isDeepStrictEqual, TextDecoder } = require("node:util");

const { buildExtensionCatalog } = require("./catalog");
const { readVerifiedFile } = require("./file-reader");
const { validateReminderDefinition } = require("./reminder-definition");

const MAX_REMINDER_BYTES = 8 * 1024;
const MAX_DIAGNOSTICS = 20;
const REMINDER_FILENAME = "reminder.md";

function validateId(id) {
    if (typeof id !== "string" || id.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
        throw new Error("Expected a portable lowercase reminder ID.");
    }
}

function createCheck(context) {
    return function check() {
        context.signal?.throwIfAborted();
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };
}

function compactDiagnostics(diagnostics) {
    return Object.freeze(diagnostics.slice(0, MAX_DIAGNOSTICS).map(item => Object.freeze({
        code: String(item.code ?? "UNKNOWN").slice(0, 128),
        file: String(item.file ?? item.relativePath ?? "").slice(0, 512),
        message: String(item.message ?? "").slice(0, 512)
    })));
}

function describe(entry) {
    let status = entry.status;
    let definition = null;
    const diagnostics = [...entry.diagnostics];

    if (entry.status === "metadata-ready") {
        try {
            definition = validateReminderDefinition(entry.manifest.definition);
            status = "definition-ready";
        } catch (error) {
            status = "invalid-definition";
            diagnostics.push({
                code: error.code ?? "INVALID_REMINDER_DEFINITION",
                file: "extension.json",
                message: error.message
            });
        }
    }

    return Object.freeze({
        id: entry.manifest?.id ?? null,
        directory: entry.directory,
        relativePath: entry.relativePath,
        status, definition,
        diagnostics: compactDiagnostics(diagnostics),
        diagnosticCount: diagnostics.length
    });
}

// This service performs descriptive discovery and document retrieval.
// It neither evaluates detectors nor grants execution authorization.
function createReminderService({ config }) {
    if (!config || typeof config.load !== "function") {
        throw new Error("Reminders require extension configuration.");
    }

    function settingsIdentity() {
        const settings = config.load();

        return Object.freeze({
            root: settings.roots.reminders,
            override: settings.overrides.reminders
        });
    }

    function assertSettings(expected) {
        if (!isDeepStrictEqual(settingsIdentity(), expected)) {
            throw new Error("Reminders location changed during retrieval. Refresh and retry.");
        }
    }

    async function observe(check) {
        check();

        const settings = settingsIdentity();
        const catalog = await buildExtensionCatalog("reminders", settings.root);

        check();
        assertSettings(settings);

        return { settings, catalog };
    }

    async function assertCurrent(observation, check) {
        check();
        assertSettings(observation.settings);

        const current = await buildExtensionCatalog("reminders", observation.settings.root);

        check();
        assertSettings(observation.settings);

        if (!isDeepStrictEqual(current, observation.catalog)) {
            throw new Error("Reminders catalog changed during retrieval. Refresh and retry.");
        }
    }

    async function list(context = {}) {
        const check = createCheck(context);
        const observation = await observe(check);
        const { catalog } = observation;
        const entries = [];

        for (const entry of catalog.entries) {
            check();
            entries.push(describe(entry));
        }

        await assertCurrent(observation, check);

        return Object.freeze({
            root: catalog.root,
            canonicalRoot: catalog.canonicalRoot,
            status: catalog.status,
            complete: catalog.complete,
            diagnostics: compactDiagnostics(catalog.diagnostics),
            diagnosticCount: catalog.diagnostics.length,
            entries: Object.freeze(entries)
        });
    }

    async function get(id, context = {}) {
        validateId(id);

        const check = createCheck(context);
        const observation = await observe(check);
        const { catalog } = observation;

        if (!catalog.complete) {
            throw new Error("Cannot retrieve a reminder from an incomplete catalog.");
        }

        const matches = catalog.entries.filter(entry => entry.manifest?.id === id);

        if (matches.length !== 1 || matches[0].status !== "metadata-ready") {
            throw new Error(`No unique metadata-ready reminder "${id}".`);
        }

        const entry = matches[0];
        const definition = validateReminderDefinition(entry.manifest.definition);

        check();

        const bytes = await readVerifiedFile(entry.directory, REMINDER_FILENAME, MAX_REMINDER_BYTES);

        check();

        let content;

        try {
            content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch (error) {
            throw new Error(`${REMINDER_FILENAME} must contain valid UTF-8.`, { cause: error });
        }

        if (!content.trim() || content.includes("\0")) {
            throw new Error(`${REMINDER_FILENAME} must contain nonempty text without NUL characters.`);
        }

        await assertCurrent(observation, check);

        return Object.freeze({
            id,
            root: catalog.canonicalRoot,
            directory: entry.directory,
            relativePath: entry.relativePath,
            definition,
            filename: REMINDER_FILENAME,
            content,
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex")
        });
    }

    return Object.freeze({ list, get });
}

module.exports = {
    createReminderService, MAX_REMINDER_BYTES, REMINDER_FILENAME,
    describeReminderCandidate: describe
};