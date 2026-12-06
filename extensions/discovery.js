const fs = require("node:fs/promises");
const path = require("node:path");
const { EXTENSION_KINDS } = require("./config");

const MANIFEST_NAME = "extension.json";

const DEFAULT_DISCOVERY_LIMITS = Object.freeze({
    maxEntries: 20000,
    maxDepth: 32,
    maxCandidates: 1000
});

class DiscoveryError extends Error {
    constructor(code, location, message) {
        super(message);
        this.code = code;
        this.location = location;
    }
}

function normalizeLimits(overrides = {}) {
    if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
        throw new Error("Discovery limits must be an object.");
    }

    const limits = { ...DEFAULT_DISCOVERY_LIMITS };

    for (const [key, value] of Object.entries(overrides)) {
        if (!Object.hasOwn(limits, key)) {
            throw new Error(`Unknown discovery limit: ${key}`);
        }

        if (!Number.isSafeInteger(value) || value < (key === "maxDepth" ? 0 : 1)) {
            throw new Error(`Invalid discovery limit: ${key}`);
        }

        limits[key] = value;
    }

    return Object.freeze(limits);
}

async function lstatIfPresent(location) {
    try {
        return await fs.lstat(location);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

function portableRelative(root, location) {
    return path.relative(root, location).split(path.sep).join("/") || ".";
}

function comparePaths(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

async function discoverExtensionRoot(kind, root, options = {}) {
    if (!EXTENSION_KINDS.includes(kind)) {
        throw new Error(`Unknown extension kind: ${kind}`);
    }

    if (typeof root !== "string" || root.includes("\0") || !path.isAbsolute(root)) {
        throw new Error("Extension discovery requires an absolute root path.");
    }

    const limits = normalizeLimits(options.limits);
    const requestedRoot = path.resolve(root);

    let canonicalRoot = requestedRoot;
    let currentDirectory = requestedRoot;
    let visitedEntries = 0;
    let visitedDirectories = 0;
    let skippedLinks = 0;

    const candidates = [];
    const diagnostics = [];

    function diagnostic(code, location, message) {
        diagnostics.push(Object.freeze({
            code,
            relativePath: portableRelative(canonicalRoot, location),
            message
        }));
    }

    function result(status) {
        const complete = status === "ready" || status === "missing";

        const publishedCandidates = status === "ready"
            ? candidates.slice().sort((a, b) => comparePaths(a.relativePath, b.relativePath))
            : [];

        return Object.freeze({
            kind,
            root: requestedRoot,
            canonicalRoot,
            status,
            complete,
            candidates: Object.freeze(publishedCandidates),
            diagnostics: Object.freeze(diagnostics.slice()),
            statistics: Object.freeze({
                visitedEntries,
                visitedDirectories,
                skippedLinks
            })
        });
    }

    async function walk(directory, depth) {
        currentDirectory = directory;

        if (depth > limits.maxDepth) {
            throw new DiscoveryError("DEPTH_LIMIT", directory,
                `Extension discovery exceeded its depth limit of ${limits.maxDepth}.`);
        }

        const info = await fs.lstat(directory);

        if (info.isSymbolicLink() || !info.isDirectory()) {
            throw new DiscoveryError("DIRECTORY_CHANGED", directory,
                "A discovered directory is no longer an ordinary directory.");
        }

        const resolved = await fs.realpath(directory);

        if (path.relative(directory, resolved) !== "") {
            throw new DiscoveryError("DIRECTORY_REDIRECTED", directory,
                "A discovered directory resolves through an unexpected filesystem alias.");
        }

        visitedDirectories++;

        const manifestPath = path.join(directory, MANIFEST_NAME);
        const marker = await lstatIfPresent(manifestPath);

        if (marker !== null) {
            if (depth === 0) {
                throw new DiscoveryError("ROOT_IS_EXTENSION", directory,
                    "The configured extension root must be a container, not an extension directory.");
            }

            if (candidates.length >= limits.maxCandidates) {
                throw new DiscoveryError("CANDIDATE_LIMIT", directory,
                    `Extension discovery exceeded its candidate limit of ${limits.maxCandidates}.`);
            }

            const regularManifest = marker.isFile() && !marker.isSymbolicLink();

            candidates.push(Object.freeze({
                kind,
                directory,
                relativePath: portableRelative(canonicalRoot, directory),
                manifestPath,
                regularManifest
            }));

            if (!regularManifest) {
                diagnostic("INVALID_MANIFEST_ENTRY", manifestPath,
                    "The extension manifest must be a regular, non-symbolic-link file.");
            }

            // Even an invalid manifest establishes a discovery boundary.
            // Never descend into an extension's implementation directories.
            return;
        }

        const children = [];
        const handle = await fs.opendir(directory);

        for await (const entry of handle) {
            visitedEntries++;

            if (visitedEntries > limits.maxEntries) {
                throw new DiscoveryError("ENTRY_LIMIT", directory,
                    `Extension discovery exceeded its entry limit of ${limits.maxEntries}.`);
            }

            if (entry.isSymbolicLink()) {
                skippedLinks++;
                continue;
            }

            if (entry.isDirectory()) {
                children.push(entry.name);
            }
        }

        children.sort(comparePaths);

        for (const name of children) {
            await walk(path.join(directory, name), depth + 1);
        }
    }

    try {
        const rootInfo = await lstatIfPresent(requestedRoot);

        if (rootInfo === null) {
            return result("missing");
        }

        if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
            throw new DiscoveryError("INVALID_ROOT", requestedRoot,
                "The extension root must be an ordinary directory.");
        }

        canonicalRoot = await fs.realpath(requestedRoot);

        await walk(canonicalRoot, 0);

        return result("ready");
    } catch (error) {
        if (error instanceof DiscoveryError) {
            diagnostic(error.code, error.location, error.message);
        } else {
            diagnostic("SCAN_FAILED", currentDirectory,
                `Extension discovery failed: ${error.message}`);
        }

        // Do not publish a partial catalog. An undiscovered extension could
        // conflict with one of the candidates found before the failure.
        return result("incomplete");
    }
}

module.exports = {
    MANIFEST_NAME,
    DEFAULT_DISCOVERY_LIMITS,
    discoverExtensionRoot
};