const fs = require("node:fs");
const path = require("node:path");
const { resolveFile, toolCall } = require("../file-utils");
const { success } = require("../tool-result");
const { walkDirectory, lstatTraversalRoot, parseBoolean } = require("../directory-utils");
const { createTreeLineCounter } = require("./line-count");

function formatSize(bytes) {
    if (bytes === null || bytes === undefined) return "?";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function run(args, context) {
    const depth = args.depth === undefined ? 3 : Number(args.depth);
    const maxEntries = args.maxEntries === undefined ? 150 : Number(args.maxEntries);
    const regexSource = String(args.regex ?? "");
    const all = parseBoolean(args.all);

    const callArgs = [
        `path=${JSON.stringify(args.path ?? "")}`,
        `depth=${depth}`,
        `maxEntries=${maxEntries}`,
        `all=${all}`,
        ...(regexSource ? [`regex=${JSON.stringify(regexSource)}`] : [])
    ].join(" ");

    const call = toolCall("tree", callArgs);

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();
        if (!args.path) throw new Error("Missing path argument.");
        if (!Number.isInteger(depth) || depth < 0) throw new Error("depth must be a non-negative integer.");
        if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("maxEntries must be a positive integer.");

        const regex = regexSource ? new RegExp(regexSource) : null;
        const countFile = createTreeLineCounter(checkpoint);

        function describeFile(file, stat) {
            const count = countFile(file, stat);
            const lines = count === null ? "lines unavailable" : `${count} ${count === 1 ? "line" : "lines"}`;
            return `${formatSize(stat ? Number(stat.size) : null)}, ${lines}`;
        }

        function matchesRegex(value) {
            if (!regex) return true;
            regex.lastIndex = 0;
            return regex.test(value);
        }

        const projectRoot = resolveFile(".", context.cwd);
        const root = resolveFile(args.path, context.cwd);

        let rootStats;

        try {
            rootStats = lstatTraversalRoot(root, { bigint: true });
        } catch (error) {
            if (error.code === "ENOENT") throw new Error(`Path not found: ${args.path}`);
            throw error;
        }
        checkpoint();

        const displayRoot = process.platform === "win32" ? String(args.path).replace(/\\/g, "/") : String(args.path);

        if (rootStats.isSymbolicLink()) {
            return success(`LINK ${JSON.stringify(path.basename(root))} [not followed]\r\n`, undefined, {
                prefix: call + `ROOT ${JSON.stringify(displayRoot)}\r\n`
            });
        }

        if (rootStats.isFile()) {
            if (regex && !matchesRegex(path.basename(root))) {
                return success(undefined, undefined, {
                    prefix: call + `[NO MATCHES] ${JSON.stringify(displayRoot)} does not match the regex.\r\n`
                });
            }

            return success(`FILE ${JSON.stringify(path.basename(root))} (${describeFile(root, rootStats)})\r\n`, undefined, {
                prefix: call + `ROOT ${JSON.stringify(displayRoot)}\r\n`
            });
        }

        if (!rootStats.isDirectory()) throw new Error("Path is neither a file nor a directory.");

        const header = call + `ROOT ${JSON.stringify(displayRoot)}/\r\n`;
        const output = [];
        const printedDirectories = new Set();
        const matchedDirectories = new Set();

        const stats = walkDirectory(root, {
            projectRoot,
            globalIgnoreFile: context.globalIgnoreFile,
            checkpoint,
            maxDepth: depth,
            maxEntries,
            all
        }, (entry, traversal) => {
            const inheritedMatch = regex && entry.ancestors.some(parent =>
                matchedDirectories.has(parent.relativePath)
            );

            const ownMatch = !regex || matchesRegex(entry.relativePath);

            if (regex && entry.type === "directory" && ownMatch) {
                matchedDirectories.add(entry.relativePath);
            }

            if (!inheritedMatch && !ownMatch) return 0;

            let emitted = 0;

            function emitDirectory(directory) {
                if (regex && printedDirectories.has(directory.relativePath)) return true;
                if (emitted >= traversal.remainingEntries) return false;

                const indent = "  ".repeat(Math.max(0, directory.depth - 1));
                output.push(`${indent}DIR ${JSON.stringify(directory.name)}/\r\n`);

                if (regex) printedDirectories.add(directory.relativePath);
                emitted++;
                return true;
            }

            // Without a regex, DFS has already emitted every parent directory.
            if (regex) {
                for (const ancestor of entry.ancestors) {
                    if (!emitDirectory(ancestor)) return emitted;
                }
            }

            if (entry.type === "directory") {
                emitDirectory(entry);
            } else {
                if (emitted >= traversal.remainingEntries) return emitted;

                const indent = "  ".repeat(Math.max(0, entry.depth - 1));
                let line;

                if (entry.type === "file") {
                    let stat = null;
                    try {
                        stat = fs.lstatSync(entry.absolutePath, { bigint: true });
                    } catch {}

                    line = `FILE ${JSON.stringify(entry.name)} (${describeFile(entry.absolutePath, stat)})`;
                } else if (entry.type === "link") {
                    line = `LINK ${JSON.stringify(entry.name)} [not followed]`;
                } else {
                    line = `OTHER ${JSON.stringify(entry.name)}`;
                }

                output.push(indent + line + "\r\n");
                emitted++;
            }

            return emitted;
        });

        if (!stats.outputEntries) {
            if (regex) {
                output.push(`[NO MATCHES] No visited entries matched ${JSON.stringify(regexSource)}.\r\n`);
            } else {
                output.push("[EMPTY] No visible entries found; the directory may be empty or all entries may be ignored.\r\n");
            }
        }

        if (stats.depthLimitReachedAtRoot) {
            output.push("[DEPTH LIMIT] Root directory was not scanned because depth=0.\r\n");
        }

        if (stats.depthLimitedDirectories) {
            output.push(`[DEPTH LIMIT] Did not enter ${stats.depthLimitedDirectories} directories at depth=${depth}; deeper entries may exist.\r\n`);
        }

        if (stats.entryLimitReached) {
            output.push(`[ENTRY LIMIT] Stopped after ${stats.outputEntries} displayed entries (maxEntries=${maxEntries}); additional entries may exist.\r\n`);
        }

        if (stats.scanLimitReached) {
            output.push(`[SCAN LIMIT] Stopped after ${stats.scannedEntries} filesystem entries. Additional entries may exist.\r\n`);
        }

        if (stats.ignoredEntries || stats.ignoredGitDirectories) {
            output.push(`[IGNORED] ${stats.ignoredEntries} entries excluded by ignore rules; ${stats.ignoredGitDirectories} .git directories excluded.\r\n`);
        }

        if (stats.unreadableDirectories) {
            output.push(`[UNREADABLE] ${stats.unreadableDirectories} directories could not be read.\r\n`);
        }

        if (stats.unreadableIgnoreFiles || stats.invalidIgnoreFiles) {
            output.push(`[IGNORE WARNINGS] ${stats.unreadableIgnoreFiles} unreadable and ${stats.invalidIgnoreFiles} invalid ignore files.\r\n`);
        }

        if (all) output.push("[ALL] Ignore filtering disabled; safety limits remain active.\r\n");

        checkpoint();

        return success(output.join(""), undefined, { prefix: header });
    } catch (error) {
        const output = `${call}[tree error] ${error.message}\r\n`;

        return { ok: false, output, structuralPrefixChars: output.length, error: error.message };
    }
}

module.exports = { run };