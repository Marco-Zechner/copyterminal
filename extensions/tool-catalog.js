const fs = require("node:fs/promises");
const path = require("node:path");

const { buildExtensionCatalog } = require("./catalog");
const { DEFAULT_DISCOVERY_LIMITS } = require("./discovery");
const { isReservedToolId } = require("./tool-names");

const MAX_CONFLICT_LOCATIONS = 20;

class CombinedDiscoveryError extends Error {
    constructor(code, location, message) {
        super(message);
        this.code = code;
        this.location = location;
    }
}

function samePath(first, second) {
    return path.relative(first, second) === "";
}

function containsPath(root, directory) {
    const relative = path.relative(root, directory);

    return relative === "" || (!path.isAbsolute(relative)
        && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function overlaps(first, second) {
    return containsPath(first, second) || containsPath(second, first);
}

function normalizeLimits(overrides = {}) {
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
        throw new Error("Combined discovery limits must be an object.");
    }

    const result = { ...DEFAULT_DISCOVERY_LIMITS };

    for (const [key, value] of Object.entries(overrides)) {
        if (!Object.hasOwn(result, key) || !Number.isSafeInteger(value)
            || value < (key === "maxDepth" ? 0 : 1)
            || value > DEFAULT_DISCOVERY_LIMITS[key]) {
            throw new Error(`Invalid combined discovery limit: ${key}`);
        }

        result[key] = value;
    }

    return Object.freeze(result);
}

function configuredRoot(settings, kind) {
    const root = settings?.roots?.[kind];

    if (typeof root !== "string" || root.includes("\0") || !path.isAbsolute(root)) {
        throw new Error(`Combined tool discovery requires an absolute configured ${kind} root.`);
    }

    return path.resolve(root);
}

function compareText(first, second) {
    return first < second ? -1 : first > second ? 1 : 0;
}

function classifyCombinedEntries(entries) {
    const groups = new Map();

    // Reclassify identities across both installation locations. The
    // individual catalogs have already performed metadata validation.
    for (const entry of entries) {
        const id = entry.manifest?.id;

        if (!id) continue;

        if (!groups.has(id)) groups.set(id, []);

        groups.get(id).push(entry);
    }

    const conflicts = new Map();

    for (const [id, group] of groups) {
        if (group.length < 2) continue;

        const locations = Object.freeze(group
            .map(entry => entry.directory)
            .sort(compareText)
            .slice(0, MAX_CONFLICT_LOCATIONS));

        conflicts.set(id, Object.freeze({
            code: "DUPLICATE_ID",
            file: "extension.json",
            message: `Multiple executable tools declare identity "tools:${id}".`,
            conflictCount: group.length,
            locations,
            omittedLocations: group.length - locations.length
        }));
    }

    return Object.freeze(entries.map(entry => {
        const id = entry.manifest?.id;

        if (!id) return entry;

        const reserved = isReservedToolId(id);
        const conflict = conflicts.get(id);

        const diagnostics = entry.diagnostics.filter(item =>
            item.code !== "DUPLICATE_ID" && item.code !== "RESERVED_ID");

        if (reserved) {
            diagnostics.push(Object.freeze({
                code: "RESERVED_ID",
                file: "extension.json",
                message: `Tool ID "${id}" is reserved by CopyTerminal.`
            }));
        }

        if (conflict) diagnostics.push(conflict);

        return Object.freeze({
            ...entry,
            identity: `tools:${id}`,
            status: reserved ? "reserved" : conflict ? "conflict" : "metadata-ready",
            diagnostics: Object.freeze(diagnostics)
        });
    }));
}

async function assertOrdinaryCanonicalDirectory(directory) {
    try {
        const info = await fs.lstat(directory);

        if (!info.isDirectory() || info.isSymbolicLink()
            || !samePath(directory, await fs.realpath(directory))) {
            throw new Error("Directory is redirected or is not an ordinary directory.");
        }
    } catch (error) {
        throw new CombinedDiscoveryError(
            "ASSOCIATED_DIRECTORY_CHANGED", directory,
            `Associated tool directory could not be verified: ${error.message}`
        );
    }
}

// This is discovery metadata only. It never loads implementations,
// approves a tool, modifies a trust record or grants project access.
async function buildCombinedToolCatalog(settings, { signal, checkpoint, limits: overrides } = {}) {
    const toolsRoot = configuredRoot(settings, "tools");
    const skillsRoot = configuredRoot(settings, "skills");
    const limits = normalizeLimits(overrides);

    let canonicalToolsRoot = toolsRoot;
    let canonicalSkillsRoot = skillsRoot;
    let availableContainer = false;
    let skillCatalog = null;

    const entries = [];
    const diagnostics = [];
    const statistics = {
        visitedEntries: 0,
        visitedDirectories: 0,
        skippedLinks: 0,
        candidates: 0,
        scannedContainers: 0
    };

    function check() {
        signal?.throwIfAborted();
        checkpoint?.();
        signal?.throwIfAborted();
    }

    function result(status) {
        const complete = status === "ready" || status === "missing";

        return Object.freeze({
            kind: "tools",

            // Preserve the existing standalone root fields for compatibility
            // with descriptive catalog consumers. Each candidate's origin
            // identifies its actual approval location.
            root: toolsRoot,
            canonicalRoot: canonicalToolsRoot,

            roots: Object.freeze({ tools: toolsRoot, skills: skillsRoot }),
            canonicalRoots: Object.freeze({
                tools: canonicalToolsRoot,
                skills: canonicalSkillsRoot
            }),

            status, complete,
            entries: complete ? classifyCombinedEntries(entries) : Object.freeze([]),
            diagnostics: Object.freeze(diagnostics.slice()),
            statistics: Object.freeze({ ...statistics })
        });
    }

    async function scan(kind, root) {
        check();

        // Share the existing discovery limits across all participating
        // roots, rather than allocate a full independent budget per skill.
        const catalog = await buildExtensionCatalog(kind, root, {
            limits: {
                maxEntries: Math.max(1, limits.maxEntries - statistics.visitedEntries),
                maxCandidates: Math.max(1, limits.maxCandidates - statistics.candidates),
                maxDepth: limits.maxDepth
            }
        });

        check();

        statistics.scannedContainers++;
        statistics.visitedEntries += catalog.statistics.visitedEntries;
        statistics.visitedDirectories += catalog.statistics.visitedDirectories;
        statistics.skippedLinks += catalog.statistics.skippedLinks;
        statistics.candidates += catalog.entries.length;

        for (const diagnostic of catalog.diagnostics) {
            diagnostics.push(Object.freeze({
                ...diagnostic,
                sourceKind: kind,
                sourceRoot: catalog.canonicalRoot
            }));
        }

        if (!catalog.complete) {
            throw new CombinedDiscoveryError(
                "INCOMPLETE_TOOL_SOURCE", root,
                `Combined tool discovery cannot establish a complete catalog for "${root}".`
            );
        }

        if (statistics.visitedEntries > limits.maxEntries
            || statistics.candidates > limits.maxCandidates) {
            throw new CombinedDiscoveryError(
                "COMBINED_DISCOVERY_LIMIT", root,
                "Combined extension discovery exceeded its shared entry or candidate budget."
            );
        }

        return catalog;
    }

    function addStandalone(catalog) {
        const origin = Object.freeze({
            kind: "standalone",
            root: catalog.canonicalRoot,
            container: catalog.canonicalRoot
        });

        for (const entry of catalog.entries) {
            entries.push(Object.freeze({ ...entry, origin }));
        }
    }

    async function addAssociated(skill) {
        check();

        if (skill.status !== "metadata-ready") {
            diagnostics.push(Object.freeze({
                code: "SKILL_TOOLS_NOT_DISCOVERED",
                sourceKind: "skills",
                sourceRoot: canonicalSkillsRoot,
                relativePath: skill.relativePath,
                message: "Associated tools are excluded because the containing skill is not uniquely metadata-ready."
            }));
            return;
        }

        if (!containsPath(canonicalSkillsRoot, skill.directory)
            || samePath(canonicalSkillsRoot, skill.directory)) {
            throw new CombinedDiscoveryError(
                "ASSOCIATED_DIRECTORY_OUTSIDE_ROOT", skill.directory,
                "Discovered skill is outside the configured canonical Skills root."
            );
        }

        await assertOrdinaryCanonicalDirectory(skill.directory);
        check();

        const container = path.join(skill.directory, "tools");
        const catalog = await scan("tools", container);

        // A missing tools/ directory is normal. If present, it must not
        // resolve through a filesystem alias outside the skill.
        if (!samePath(catalog.canonicalRoot, container)) {
            throw new CombinedDiscoveryError(
                "ASSOCIATED_DIRECTORY_REDIRECTED", container,
                "Associated tool container resolves to an unexpected directory."
            );
        }

        await assertOrdinaryCanonicalDirectory(skill.directory);
        check();

        if (catalog.status === "missing") return;

        await assertOrdinaryCanonicalDirectory(container);
        check();

        availableContainer = true;

        const origin = Object.freeze({
            kind: "skill",
            root: canonicalSkillsRoot,
            container,
            skillId: skill.manifest.id,
            skillDirectory: skill.directory,
            skillRelativePath: skill.relativePath
        });

        for (const entry of catalog.entries) {
            if (!containsPath(container, entry.directory) || samePath(container, entry.directory)) {
                throw new CombinedDiscoveryError(
                    "ASSOCIATED_DIRECTORY_OUTSIDE_ROOT", entry.directory,
                    "Associated tool is outside its skill's tools container."
                );
            }

            entries.push(Object.freeze({
                ...entry,
                relativePath: `${skill.relativePath}/tools/${entry.relativePath}`,
                origin
            }));
        }
    }

    try {
        check();

        // Overlapping roots would make ownership and duplicate resolution
        // ambiguous. Reject even before traversing their contents.
        if (overlaps(toolsRoot, skillsRoot)) {
            throw new CombinedDiscoveryError(
                "OVERLAPPING_EXTENSION_ROOTS", toolsRoot,
                "Configured Tools and Skills roots must be separate, non-overlapping directories."
            );
        }

        const standalone = await scan("tools", toolsRoot);
        canonicalToolsRoot = standalone.canonicalRoot;

        skillCatalog = await scan("skills", skillsRoot);
        canonicalSkillsRoot = skillCatalog.canonicalRoot;

        if (overlaps(canonicalToolsRoot, canonicalSkillsRoot)) {
            throw new CombinedDiscoveryError(
                "OVERLAPPING_EXTENSION_ROOTS", canonicalToolsRoot,
                "Canonical Tools and Skills roots overlap."
            );
        }

        availableContainer = standalone.status === "ready";

        addStandalone(standalone);

        // Skill discovery stops at manifests. Only the dedicated tools/
        // container of an eligible skill receives a separate tool scan.
        for (const skill of skillCatalog.entries) {
            await addAssociated(skill);
        }

        check();

        // Stable ordering, independent of filesystem enumeration order.
        entries.sort((first, second) =>
            compareText(first.origin.kind, second.origin.kind)
            || compareText(first.relativePath, second.relativePath)
            || compareText(first.directory, second.directory));

        return result(availableContainer ? "ready" : "missing");
    } catch (error) {
        // Cancellation must propagate rather than masquerade as an
        // incomplete filesystem observation.
        check();

        if (!(error instanceof CombinedDiscoveryError)) throw error;

        diagnostics.push(Object.freeze({
            code: error.code,
            location: error.location,
            message: error.message
        }));

        // Do not publish a partial executable identity namespace.
        return result("incomplete");
    }
}

function captureToolSettings(config) {
    const settings = config.load();

    return Object.freeze({
        roots: Object.freeze({ tools: settings.roots.tools, skills: settings.roots.skills }),
        overrides: Object.freeze({ tools: settings.overrides.tools, skills: settings.overrides.skills })
    });
}

async function buildCombinedToolRegistry(settings, context = {}) {
    const catalog = await buildCombinedToolCatalog(settings, context);
    const { buildToolRegistrySnapshot } = require("./tool-registry");
    const snapshot = await buildToolRegistrySnapshot(catalog);
    context.signal?.throwIfAborted();
    context.checkpoint?.();
    context.signal?.throwIfAborted();

    return Object.freeze({
        ...snapshot, roots: catalog.roots, canonicalRoots: catalog.canonicalRoots
    });
}

module.exports = {
    buildCombinedToolCatalog, buildCombinedToolRegistry, captureToolSettings,
    MAX_CONFLICT_LOCATIONS
};