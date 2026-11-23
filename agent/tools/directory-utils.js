const fs = require("node:fs");
const path = require("node:path");
const ignore = require("ignore");

const GLOBAL_IGNORE_FILE = path.resolve(__dirname, "../../default.gitignore");
const DEFAULT_SCAN_LIMIT = 50000;

function parseBoolean(value) {
    return value === true || String(value).toLowerCase() === "true";
}

function addIgnoreMatcher(contents, baseRelativePath, scopes, stats) {
    try {
        const matcher = ignore();
        if (contents.length) matcher.add(contents);
        scopes.push({ baseRelativePath, matcher });
    } catch {
        stats.invalidIgnoreFiles++;
    }
}

function addGlobalIgnore(scopes, stats) {
    try {
        const stat = fs.lstatSync(GLOBAL_IGNORE_FILE);
        if (!stat.isFile() || stat.isSymbolicLink()) return;

        const contents = fs.readFileSync(GLOBAL_IGNORE_FILE, "utf8").replace(/^\uFEFF/, "");
        addIgnoreMatcher(contents, "", scopes, stats);
    } catch (error) {
        if (error.code !== "ENOENT") stats.unreadableIgnoreFiles++;
    }
}

function addProjectIgnore(directory, baseRelativePath, scopes, stats) {
    const file = path.join(directory, ".gitignore");

    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink()) return;

        const contents = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
        addIgnoreMatcher(contents, baseRelativePath, scopes, stats);
    } catch (error) {
        if (error.code !== "ENOENT") stats.unreadableIgnoreFiles++;
    }
}

function isIgnored(relativePath, isDirectory, scopes) {
    const normalized = relativePath.replace(/\\/g, "/");
    let ignored = false;

    for (const scope of scopes) {
        const local = path.posix.relative(scope.baseRelativePath || ".", normalized);

        if (!local || local === "." || local === ".." || local.startsWith("../")) continue;

        const testPath = isDirectory
            ? `${local.replace(/\/+$/, "")}/`
            : local;

        const result = scope.matcher.test(testPath);

        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
    }

    return ignored;
}

function createStats() {
    return {
        scannedEntries: 0,
        filesVisited: 0,
        outputEntries: 0,
        ignoredEntries: 0,
        ignoredGitDirectories: 0,
        unreadableDirectories: 0,
        unreadableIgnoreFiles: 0,
        invalidIgnoreFiles: 0,
        depthLimitedDirectories: 0,
        depthLimitReachedAtRoot: false,
        scanLimitReached: false,
        entryLimitReached: false,
        fileLimitReached: false,
        stopped: false
    };
}

function walkDirectory(root, options, visitor) {
    const maxDepth = options.maxDepth ?? 3;
    const maxEntries = options.maxEntries ?? Infinity;
    const maxFiles = options.maxFiles ?? Infinity;
    const scanLimit = options.scanLimit ?? DEFAULT_SCAN_LIMIT;
    const all = parseBoolean(options.all);

    if (!Number.isInteger(maxDepth) || maxDepth < 0) {
        throw new Error("maxDepth must be a non-negative integer.");
    }

    if (maxEntries !== Infinity && (!Number.isInteger(maxEntries) || maxEntries < 1)) {
        throw new Error("maxEntries must be a positive integer.");
    }

    if (maxFiles !== Infinity && (!Number.isInteger(maxFiles) || maxFiles < 1)) {
        throw new Error("maxFiles must be a positive integer.");
    }

    if (!Number.isInteger(scanLimit) || scanLimit < 1) {
        throw new Error("scanLimit must be a positive integer.");
    }

    if (typeof visitor !== "function") {
        throw new Error("A directory visitor callback is required.");
    }

    const rootStats = fs.lstatSync(root);

    if (rootStats.isSymbolicLink()) {
        throw new Error("The selected root is a symbolic link and will not be followed.");
    }

    if (!rootStats.isDirectory()) {
        throw new Error("The selected root is not a directory.");
    }

    const stats = createStats();
    const globalScopes = [];

    if (!all) addGlobalIgnore(globalScopes, stats);

    function visitDirectory(directory, relativeDirectory, depth, ancestors, inheritedScopes) {
        if (stats.stopped) return;

        if (depth >= maxDepth) {
            if (relativeDirectory) stats.depthLimitedDirectories++;
            else stats.depthLimitReachedAtRoot = true;
            return;
        }

        const scopes = inheritedScopes.slice();

        if (!all) {
            addProjectIgnore(directory, relativeDirectory, scopes, stats);
        }

        let entries;

        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
            stats.unreadableDirectories++;
            return;
        }

        entries.sort((a, b) => {
            const aDir = a.isDirectory() ? 0 : 1;
            const bDir = b.isDirectory() ? 0 : 1;

            return aDir - bDir || a.name.localeCompare(b.name, undefined, {
                numeric: true,
                sensitivity: "base"
            });
        });

        for (const entry of entries) {
            if (stats.stopped) return;

            if (stats.scannedEntries >= scanLimit) {
                stats.scanLimitReached = true;
                stats.stopped = true;
                return;
            }

            stats.scannedEntries++;

            const relative = relativeDirectory
                ? `${relativeDirectory}/${entry.name}`
                : entry.name;

            const absolute = path.join(directory, entry.name);
            const entryDepth = depth + 1;
            const isDirectory = entry.isDirectory();
            const isSymbolicLink = entry.isSymbolicLink();

            if (!all && isDirectory && entry.name === ".git") {
                stats.ignoredGitDirectories++;

                if (stats.scannedEntries >= scanLimit) {
                    stats.scanLimitReached = true;
                    stats.stopped = true;
                    return;
                }

                continue;
            }

            if (!all && isIgnored(relative, isDirectory, scopes)) {
                stats.ignoredEntries++;

                if (stats.scannedEntries >= scanLimit) {
                    stats.scanLimitReached = true;
                    stats.stopped = true;
                    return;
                }

                continue;
            }

            const type = isSymbolicLink
                ? "link"
                : isDirectory
                    ? "directory"
                    : entry.isFile()
                        ? "file"
                        : "other";

            const item = {
                name: entry.name,
                absolutePath: absolute,
                relativePath: relative,
                depth: entryDepth,
                type,
                ancestors
            };

            if (type === "file") stats.filesVisited++;

            const result = visitor(item, {
                remainingEntries: maxEntries === Infinity
                    ? Infinity
                    : Math.max(0, maxEntries - stats.outputEntries),
                stats
            });

            const count = typeof result === "number"
                ? result
                : Number(result?.count ?? 0);

            if (!Number.isSafeInteger(count) || count < 0) {
                throw new Error("Directory visitor returned an invalid entry count.");
            }

            stats.outputEntries += count;

            if (maxEntries !== Infinity && stats.outputEntries >= maxEntries) {
                stats.entryLimitReached = true;
                stats.stopped = true;
                return;
            }

            if (result?.stop) {
                stats.stopped = true;
                return;
            }

            if (type === "file" && maxFiles !== Infinity && stats.filesVisited >= maxFiles) {
                stats.fileLimitReached = true;
                stats.stopped = true;
                return;
            }

            if (stats.scannedEntries >= scanLimit) {
                stats.scanLimitReached = true;
                stats.stopped = true;
                return;
            }

            if (type === "directory") {
                const nextAncestors = ancestors.concat({
                    name: entry.name,
                    relativePath: relative,
                    depth: entryDepth,
                    absolutePath: absolute
                });

                visitDirectory(absolute, relative, entryDepth, nextAncestors, scopes);
            }
        }
    }

    visitDirectory(root, "", 0, [], globalScopes);

    return stats;
}

module.exports = {
    walkDirectory,
    parseBoolean,
    DEFAULT_SCAN_LIMIT
};