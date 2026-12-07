const { createHash } = require("node:crypto");
const { isDeepStrictEqual, TextDecoder } = require("node:util");
const { buildExtensionCatalog } = require("./catalog");
const { buildCombinedToolCatalog, captureToolSettings } = require("./tool-catalog");
const { readVerifiedFile } = require("./file-reader");

const SKILL_LOD_LIMITS = Object.freeze({ 0: 256 * 1024, 1: 16 * 1024, 2: 2 * 1024 });
const DEFAULT_SKILL_PAGE_SIZE = 20;
const MAX_SKILL_PAGE_SIZE = 50;
const MAX_SKILL_QUERY_LENGTH = 256;
const MAX_DIAGNOSTICS = 20;
const MAX_ASSOCIATED_TOOL_REFERENCES = 16;

function validateId(id) {
    if (typeof id !== "string" || id.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
        throw new Error("Expected a portable lowercase skill ID.");
    }
}

function validateLod(lod) {
    if (!Number.isInteger(lod) || !Object.hasOwn(SKILL_LOD_LIMITS, lod)) {
        throw new Error("Skill LOD must be 0, 1 or 2.");
    }
}

function validateRequest(request, allowed) {
    if (!request || typeof request !== "object"
        || ![Object.prototype, null].includes(Object.getPrototypeOf(request))) {
        throw new Error("Expected a skill request object.");
    }

    for (const key of Object.keys(request)) {
        if (!allowed.includes(key)) throw new Error(`Unknown skill request argument: ${key}`);
    }
}

function normalizePage(request) {
    const offset = request.offset ?? 0;
    const limit = request.limit ?? DEFAULT_SKILL_PAGE_SIZE;

    if (!Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SKILL_PAGE_SIZE) {
        throw new Error("Invalid skill pagination.");
    }

    return { offset, limit };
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

async function readLod(entry, lod, check) {
    validateLod(lod);

    if (entry.status !== "metadata-ready") throw new Error("Skill is not metadata-ready.");

    check();

    const filename = `LOD${lod}.md`;
    const bytes = await readVerifiedFile(entry.directory, filename, SKILL_LOD_LIMITS[lod]);

    check();

    let content;

    try {
        // Preserve the actual text, including an optional UTF-8 BOM.
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (error) {
        throw new Error(`${filename} must contain valid UTF-8.`, { cause: error });
    }

    if (!content.trim() || content.includes("\0")) {
        throw new Error(`${filename} must contain nonempty text without NUL characters.`);
    }

    return Object.freeze({
        lod, filename, content, bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex")
    });
}

function createSkillService({ config }) {
    if (!config || typeof config.load !== "function") {
        throw new Error("Skills require extension configuration.");
    }

    function settingsIdentity() {
        const settings = config.load();

        return { root: settings.roots.skills, override: settings.overrides.skills };
    }

    function assertSettings(expected) {
        if (!isDeepStrictEqual(settingsIdentity(), expected)) {
            throw new Error("Skills location changed during discovery. Refresh and retry.");
        }
    }

    async function observe(check) {
        check();

        const settings = settingsIdentity();
        const catalog = await buildExtensionCatalog("skills", settings.root);

        check();
        assertSettings(settings);

        return { settings, catalog };
    }

    async function assertCurrent(observation, check) {
        check();
        assertSettings(observation.settings);

        const current = await buildExtensionCatalog("skills", observation.settings.root);

        check();
        assertSettings(observation.settings);

        if (!isDeepStrictEqual(current, observation.catalog)) {
            throw new Error("Skills catalog changed during retrieval. Refresh and retry.");
        }
    }

    async function describeAssociatedTools(observation, rows, check) {
        const eligible = rows.filter(row => ["metadata-ready", "description-unavailable"].includes(row.status));

        if (!eligible.length) {
            await assertCurrent(observation, check);
            return rows;
        }

        // Informational discovery only: never load implementation code,
        // verify trust, or publish an executable registry from Skills.
        const settings = captureToolSettings(config);
        assertSettings(observation.settings);
        const combined = await buildCombinedToolCatalog(settings, { checkpoint: check });

        await assertCurrent(observation, check);

        if (!isDeepStrictEqual(captureToolSettings(config), settings)) {
            throw new Error("Tool locations changed during skill retrieval. Refresh and retry.");
        }

        if (combined.complete && combined.canonicalRoots.skills !== observation.catalog.canonicalRoot) {
            throw new Error("Skills catalog location changed during associated-tool discovery.");
        }

        const bySkill = new Map();

        if (combined.complete) {
            for (const candidate of combined.entries) {
                check();
                if (candidate.origin?.kind !== "skill") continue;

                const key = candidate.origin.skillRelativePath;
                if (!bySkill.has(key)) bySkill.set(key, []);
                bySkill.get(key).push(candidate);
            }
        }

        return rows.map(row => {
            if (!eligible.includes(row)) return row;

            const matches = (bySkill.get(row.relativePath) ?? [])
                .filter(candidate => candidate.origin.skillId === row.id);
            const entries = matches.slice(0, MAX_ASSOCIATED_TOOL_REFERENCES).map(candidate => Object.freeze({
                id: candidate.manifest?.id ?? null,
                status: candidate.status
            }));

            return Object.freeze({
                ...row,
                associatedTools: Object.freeze({
                    complete: combined.complete,
                    total: combined.complete ? matches.length : null,
                    omitted: combined.complete ? matches.length - entries.length : null,
                    entries: Object.freeze(entries)
                })
            });
        });
    }

    function catalogDetails(catalog) {
        return {
            root: catalog.root,
            canonicalRoot: catalog.canonicalRoot,
            status: catalog.status,
            complete: catalog.complete,
            diagnostics: compactDiagnostics(catalog.diagnostics),
            diagnosticCount: catalog.diagnostics.length
        };
    }

    function entryDetails(entry) {
        return {
            id: entry.manifest?.id ?? null,
            relativePath: entry.relativePath,
            status: entry.status,
            diagnostics: compactDiagnostics(entry.diagnostics),
            diagnosticCount: entry.diagnostics.length
        };
    }

    async function summarize(entry, check) {
        const details = entryDetails(entry);

        if (entry.status !== "metadata-ready") return Object.freeze(details);

        try {
            const document = await readLod(entry, 2, check);

            return Object.freeze({
                ...details, description: document.content,
                descriptionBytes: document.bytes,
                descriptionSha256: document.sha256
            });
        } catch (error) {
            check();

            return Object.freeze({
                ...details,
                status: "description-unavailable",
                error: String(error.message || error).slice(0, 512)
            });
        }
    }

    function pageResult(catalog, page, entries, total, extras = {}) {
        return Object.freeze({
            ...catalogDetails(catalog),
            ...extras,
            offset: page.offset,
            limit: page.limit,
            total,
            nextOffset: page.offset + entries.length < total
                ? page.offset + entries.length : null,
            entries: Object.freeze(entries)
        });
    }

    async function list(request = {}, context = {}) {
        validateRequest(request, ["offset", "limit"]);

        const page = normalizePage(request);
        const check = createCheck(context);
        const observation = await observe(check);
        const { catalog } = observation;
        const entries = [];

        // Only the requested page's LOD2 contents are read.
        for (const entry of catalog.entries.slice(page.offset, page.offset + page.limit)) {
            entries.push(await summarize(entry, check));
        }

        const described = await describeAssociatedTools(observation, entries, check);

        return pageResult(catalog, page, described, catalog.entries.length);
    }

    async function search(request, context = {}) {
        validateRequest(request, ["query", "offset", "limit"]);

        if (typeof request.query !== "string" || !request.query.trim()
            || request.query.length > MAX_SKILL_QUERY_LENGTH || request.query.includes("\0")) {
            throw new Error("Expected a nonempty skill search query of at most 256 characters.");
        }

        const query = request.query.trim();
        const terms = query.toLowerCase().split(/\s+/);
        const page = normalizePage(request);
        const check = createCheck(context);
        const observation = await observe(check);
        const { catalog } = observation;

        const entries = [];
        let total = 0;
        let unavailable = 0;

        // Search is deterministic, literal and case-insensitive. It does
        // not load LOD1 or LOD0 and never evaluates extension code.
        for (const entry of catalog.entries) {
            check();

            const row = await summarize(entry, check);

            if (row.status !== "metadata-ready") {
                unavailable++;
                continue;
            }

            const searchable = `${row.id}\n${row.description}`.toLowerCase();

            if (!terms.every(term => searchable.includes(term))) continue;

            if (total >= page.offset && entries.length < page.limit) entries.push(row);

            total++;
        }

        const described = await describeAssociatedTools(observation, entries, check);

        return pageResult(catalog, page, described, total, { query, unavailable });
    }

    async function get(request, context = {}) {
        validateRequest(request, ["id", "lod"]);
        validateId(request.id);
        validateLod(request.lod);

        const check = createCheck(context);
        const observation = await observe(check);
        const { catalog } = observation;

        if (!catalog.complete) throw new Error("Cannot retrieve a skill from an incomplete catalog.");

        const matches = catalog.entries.filter(entry => entry.manifest?.id === request.id);

        if (matches.length !== 1 || matches[0].status !== "metadata-ready") {
            throw new Error(`No unique metadata-ready skill "${request.id}".`);
        }

        const entry = matches[0];
        const document = await readLod(entry, request.lod, check);

        const [details] = await describeAssociatedTools(observation, [entryDetails(entry)], check);

        return Object.freeze({
            id: request.id,
            root: catalog.canonicalRoot,
            directory: entry.directory,
            relativePath: entry.relativePath,
            associatedTools: details.associatedTools,
            ...document
        });
    }

    return Object.freeze({ list, search, get });
}

module.exports = {
    createSkillService, SKILL_LOD_LIMITS,
    DEFAULT_SKILL_PAGE_SIZE, MAX_SKILL_PAGE_SIZE, MAX_SKILL_QUERY_LENGTH
};