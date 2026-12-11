const fs = require("node:fs");
const path = require("node:path");
const ignore = require("ignore");

const GLOBAL_IGNORE_FILE = path.resolve(__dirname, "../../default.gitignore");
const DEFAULT_SCAN_LIMIT = 50000;
const DIRECTORY_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function compareDirectoryEntries(a, b) {
    const aDir = a.isDirectory() ? 0 : 1;
    const bDir = b.isDirectory() ? 0 : 1;

    return aDir - bDir || DIRECTORY_COLLATOR.compare(a.name, b.name) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function parseBoolean(value) {
    return value === true || String(value).toLowerCase() === "true";
}

function relativeTo(base, target) {
    const relative = path.relative(base, target);

    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return null;
    }

    return relative.split(path.sep).join("/");
}

function createIgnoreScope(base, contents, allowedDirectories = []) {
    const matcher = ignore({ ignorecase: false });

    matcher.add(contents);
    matcher.add(allowedDirectories);

    return { base, contents, allowedDirectories, matcher };
}

function addIgnoreFile(file, base, scopes, stats) {
    try {
        const stat = fs.lstatSync(file);

        if (!stat.isFile() || stat.isSymbolicLink()) return;

        const contents = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");

        try {
            scopes.push(createIgnoreScope(base, contents));
        } catch {
            stats.invalidIgnoreFiles++;
        }
    } catch (error) {
        if (error.code !== "ENOENT") stats.unreadableIgnoreFiles++;
    }
}

function addGlobalIgnore(root, scopes, stats, file = GLOBAL_IGNORE_FILE) {
    addIgnoreFile(file, root, scopes, stats);
}

function addProjectIgnore(directory, scopes, stats) {
    addIgnoreFile(path.join(directory, ".gitignore"), directory, scopes, stats);
}

function isIgnored(absolutePath, isDirectory, scopes) {
    let ignored = false;

    for (const scope of scopes) {
        const local = relativeTo(scope.base, absolutePath);

        if (!local) continue;

        const testPath = isDirectory ? `${local}/` : local;
        const result = scope.matcher.test(testPath);

        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
    }

    return ignored;
}

// Only called for directories that are visible after evaluating all scopes,
// or that belong to the explicitly selected traversal root.
function allowDirectory(scopes, directory) {
    return scopes.map(scope => {
        const local = relativeTo(scope.base, directory);

        if (!local || !scope.matcher.test(`${local}/`).ignored) {
            return scope;
        }

        // Override the exclusion of this specific parent directory, while
        // preserving rules that independently exclude its children.
        const escaped = local.replace(/([\\*?\[\]])/g, "\\$1");
        const rule = `!/${escaped}/`;

        return createIgnoreScope(scope.base, scope.contents, [
            ...scope.allowedDirectories,
            rule
        ]);
    });
}

function loadAncestorScopes(projectRoot, root, scopes, stats, checkpoint) {
    const relative = relativeTo(projectRoot, root);

    if (relative === null) {
        throw new Error("Traversal root is outside the selected project.");
    }

    if (!relative) return scopes;

    let directory = projectRoot;

    for (const part of relative.split("/")) {
        checkpoint();
        addProjectIgnore(directory, scopes, stats);

        directory = path.join(directory, part);
        scopes = allowDirectory(scopes, directory);
    }

    return scopes;
}

// Check every component before accessing the next one. A final symlink
// may be reported by a tool, but intermediate symlinks must not be followed.
function lstatTraversalRoot(target, { bigint = false } = {}) {
    const absolute = path.resolve(target);
    const volume = path.parse(absolute).root;
    const parts = absolute.slice(volume.length).split(path.sep).filter(Boolean);

    if (!parts.length) return fs.lstatSync(volume, { bigint });

    let current = volume;

    for (let i = 0; i < parts.length; i++) {
        current = path.join(current, parts[i]);

        const stat = fs.lstatSync(current, { bigint });

        if (i === parts.length - 1) return stat;

        if (stat.isSymbolicLink()) {
            throw new Error(`Symbolic link in traversal path will not be followed: ${current}`);
        }

        if (!stat.isDirectory()) {
            throw new Error(`Traversal path component is not a directory: ${current}`);
        }
    }

    throw new Error("Invalid traversal path.");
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
    const checkpoint = options.checkpoint ?? (() => {});
    checkpoint();

    root = path.resolve(root);

    const projectRoot = path.resolve(options.projectRoot ?? root);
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

    const rootStats = lstatTraversalRoot(root);
    checkpoint();

    if (rootStats.isSymbolicLink()) {
        throw new Error("The selected root is a symbolic link and will not be followed.");
    }

    if (!rootStats.isDirectory()) {
        throw new Error("The selected root is not a directory.");
    }

    const stats = createStats();
    let rootScopes = [];

    if (relativeTo(projectRoot, root) === null) {
        throw new Error("Traversal root is outside the selected project.");
    }

    if (!all) {
        addGlobalIgnore(root, rootScopes, stats, options.globalIgnoreFile);
        checkpoint();
        rootScopes = loadAncestorScopes(projectRoot, root, rootScopes, stats, checkpoint);
    }

    function visitDirectory(directory, relativeDirectory, depth, ancestors, inheritedScopes) {
        checkpoint();

        if (stats.stopped) return;

        if (depth >= maxDepth) {
            if (relativeDirectory) stats.depthLimitedDirectories++;
            else stats.depthLimitReachedAtRoot = true;
            return;
        }

        const scopes = inheritedScopes.slice();

        if (!all) {
            addProjectIgnore(directory, scopes, stats);
        }

        checkpoint();

        let entries;

        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
            checkpoint();
            stats.unreadableDirectories++;
            return;
        }

        checkpoint();
        entries.sort(compareDirectoryEntries);
        checkpoint();

        for (const entry of entries) {
            checkpoint();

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

            if (!all && isDirectory && (entry.name === ".git" || (process.platform === "win32" && entry.name.toLowerCase() === ".git"))) {
                stats.ignoredGitDirectories++;

                if (stats.scannedEntries >= scanLimit) {
                    stats.scanLimitReached = true;
                    stats.stopped = true;
                    return;
                }

                continue;
            }

            if (!all && isIgnored(absolute, isDirectory, scopes)) {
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

            checkpoint();

            const count = typeof result === "number"
                ? result
                : Number(result?.count ?? 0);

            if (!Number.isSafeInteger(count) || count < 0) {
                throw new Error("Directory visitor returned an invalid entry count.");
            }

            if (count > maxEntries - stats.outputEntries) {
                throw new Error("Directory visitor exceeded the remaining entry budget.");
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

                visitDirectory(absolute, relative, entryDepth, nextAncestors, all ? scopes : allowDirectory(scopes, absolute));
            }
        }
    }

    visitDirectory(root, "", 0, [], rootScopes);
    checkpoint();

    return stats;
}

module.exports = {
    walkDirectory,
    lstatTraversalRoot,
    parseBoolean,
    GLOBAL_IGNORE_FILE,
    DEFAULT_SCAN_LIMIT
};