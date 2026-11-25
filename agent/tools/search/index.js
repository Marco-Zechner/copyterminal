const fs = require("node:fs");
const path = require("node:path");
const { resolveFile, toolCall } = require("../file-utils");
const { success } = require("../tool-result");
const { walkDirectory, lstatTraversalRoot, parseBoolean } = require("../directory-utils");

const MAX_FILE_SIZE = 5 * 1024 * 1024;

function run(args, context) {
    const query = String(args.query ?? "");
    const regexMode = parseBoolean(args.regex);
    const caseSensitive = parseBoolean(args.caseSensitive);
    const all = parseBoolean(args.all);

    const linesAround = args.linesAround === undefined ? 0 : Number(args.linesAround);
    const maxEntries = args.maxEntries === undefined ? 40 : Number(args.maxEntries);
    const maxFiles = args.maxFiles === undefined ? 500 : Number(args.maxFiles);
    const depth = args.depth === undefined ? 8 : Number(args.depth);

    const call = toolCall("search", [
        `query=${JSON.stringify(query)}`,
        `path=${JSON.stringify(args.path ?? "")}`,
        `regex=${regexMode}`,
        `caseSensitive=${caseSensitive}`,
        `linesAround=${linesAround}`,
        `maxEntries=${maxEntries}`,
        `maxFiles=${maxFiles}`,
        `depth=${depth}`,
        `all=${all}`
    ].join(" "));

    const checkpoint = () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };

    try {
        checkpoint();

        if (!query) throw new Error("Missing query argument.");
        if (!args.path) throw new Error("Missing path argument.");

        if (!Number.isInteger(linesAround) || linesAround < 0) throw new Error("linesAround must be a non-negative integer.");
        if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("maxEntries must be a positive integer.");
        if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new Error("maxFiles must be a positive integer.");
        if (!Number.isInteger(depth) || depth < 0) throw new Error("depth must be a non-negative integer.");

        const regex = regexMode ? new RegExp(query, caseSensitive ? "u" : "iu") : null;
        const normalizedQuery = caseSensitive ? query : query.toLowerCase();

        function matches(line) {
            if (regex) return regex.test(line);
            return (caseSensitive ? line : line.toLowerCase()).includes(normalizedQuery);
        }

        const projectRoot = resolveFile(".", context.cwd);
        const root = resolveFile(args.path, context.cwd);

        let rootStats;

        try {
            rootStats = lstatTraversalRoot(root);
        } catch (error) {
            if (error.code === "ENOENT") throw new Error(`Path not found: ${args.path}`);
            throw error;
        }
        checkpoint();

        const results = [];

        let totalMatches = 0;
        let binaryFiles = 0;
        let largeFiles = 0;
        let unreadableFiles = 0;
        let filesConsidered = 0;
        let filesSearched = 0;
        let walkStats = null;
        let rootEntryLimitReached = false;
        let rootIsSymlink = false;

        function searchFile(file, remainingMatches) {
            checkpoint();

            let stat;

            try {
                stat = fs.lstatSync(file.absolute);
            } catch {
                checkpoint();
                unreadableFiles++;
                return 0;
            }

            checkpoint();

            if (stat.isSymbolicLink() || !stat.isFile()) {
                unreadableFiles++;
                return 0;
            }

            if (stat.size > MAX_FILE_SIZE) {
                largeFiles++;
                return 0;
            }

            let buffer;

            try {
                buffer = fs.readFileSync(file.absolute);
            } catch {
                checkpoint();
                unreadableFiles++;
                return 0;
            }

            // Cancellation checks must remain outside filesystem error handlers.
            checkpoint();

            if (buffer.subarray(0, Math.min(buffer.length, 8192)).includes(0)) {
                binaryFiles++;
                return 0;
            }

            const lines = buffer.toString("utf8").split(/\r\n|\r|\n/);
            let foundInFile = 0;

            filesSearched++;

            for (let i = 0; i < lines.length; i++) {
                if (i % 256 === 0) checkpoint();

                if (!matches(lines[i])) continue;

                foundInFile++;
                totalMatches++;

                const from = Math.max(0, i - linesAround);
                const to = Math.min(lines.length - 1, i + linesAround);

                results.push({
                    file: file.relative,
                    line: i + 1,
                    lines: lines.slice(from, to + 1),
                    from: from + 1,
                    matchIndex: i - from
                });

                if (foundInFile >= remainingMatches) break;
            }

            checkpoint();

            return foundInFile;
        }

        if (rootStats.isSymbolicLink()) {
            rootIsSymlink = true;
        } else if (rootStats.isFile()) {
            filesConsidered = 1;
            searchFile({ absolute: root, relative: path.basename(root) }, maxEntries);
            rootEntryLimitReached = totalMatches >= maxEntries;
        } else if (rootStats.isDirectory()) {
            walkStats = walkDirectory(root, {
                projectRoot,
                globalIgnoreFile: context.globalIgnoreFile,
                checkpoint,
                maxDepth: depth,
                maxEntries,
                maxFiles,
                all
            }, (entry, traversal) => {
                if (entry.type !== "file") return 0;

                return searchFile({
                    absolute: entry.absolutePath,
                    relative: entry.relativePath
                }, traversal.remainingEntries);
            });

            filesConsidered = walkStats.filesVisited;
        } else {
            throw new Error("Path is not a regular file or directory.");
        }

        const entryLimitReached = rootEntryLimitReached || Boolean(walkStats?.entryLimitReached);

        const incomplete = Boolean(
            entryLimitReached ||
            walkStats?.fileLimitReached ||
            walkStats?.scanLimitReached ||
            walkStats?.depthLimitReachedAtRoot ||
            walkStats?.depthLimitedDirectories ||
            walkStats?.unreadableDirectories ||
            walkStats?.unreadableIgnoreFiles ||
            walkStats?.invalidIgnoreFiles ||
            unreadableFiles ||
            largeFiles ||
            rootIsSymlink
        );

        const header = call + `ROOT ${JSON.stringify(args.path)}\r\n` +
            `SEARCH ${JSON.stringify(query)} (${regexMode ? "regex" : "literal"}, ${caseSensitive ? "case-sensitive" : "case-insensitive"})\r\n\r\n`;

        let output = "";

        if (rootIsSymlink) {
            output += "[SYMLINK] Selected root is a symbolic link and was not followed.\r\n";
        } else if (!results.length) {
            output += "[NO MATCHES] No matching lines found in the searched files.\r\n";
        } else {
            for (const result of results) {
                checkpoint();

                output += `FILE ${JSON.stringify(result.file)}:${result.line}\r\n`;

                for (let i = 0; i < result.lines.length; i++) {
                    if (i % 256 === 0) checkpoint();
                    const lineNumber = result.from + i;
                    const marker = i === result.matchIndex ? ">" : " ";
                    output += `${marker} ${String(lineNumber).padStart(5)} | ${result.lines[i]}\r\n`;
                }

                output += "\r\n";
            }
        }

        output += "SUMMARY\r\n";
        output += `  Files considered: ${filesConsidered}\r\n`;
        output += `  Files searched: ${filesSearched}\r\n`;
        output += `  Matches found: ${incomplete ? "at least " : ""}${totalMatches}\r\n`;
        output += `  Matches displayed: ${results.length}\r\n`;

        if (incomplete) {
            output += "[INCOMPLETE] Results are partial; additional matching lines may exist.\r\n";
        }

        if (entryLimitReached) {
            output += `[ENTRY LIMIT] Stopped after maxEntries=${maxEntries} matches; additional matches may exist.\r\n`;
        }

        if (walkStats?.fileLimitReached) {
            output += `[FILE LIMIT] Stopped after maxFiles=${maxFiles} files; additional eligible files may exist.\r\n`;
        }

        if (walkStats?.depthLimitReachedAtRoot) {
            output += `[DEPTH LIMIT] Root directory was not scanned because depth=0.\r\n`;
        }

        if (walkStats?.depthLimitedDirectories) {
            output += `[DEPTH LIMIT] Did not enter ${walkStats.depthLimitedDirectories} directories at depth=${depth}; deeper files may exist.\r\n`;
        }

        if (walkStats?.scanLimitReached) {
            output += `[SCAN LIMIT] Stopped after ${walkStats.scannedEntries} filesystem entries. Additional files may exist.\r\n`;
        }

        if (walkStats?.ignoredEntries || walkStats?.ignoredGitDirectories) {
            output += `[IGNORED] ${walkStats.ignoredEntries} entries excluded by ignore rules; ${walkStats.ignoredGitDirectories} .git directories excluded.\r\n`;
        }

        if (binaryFiles) output += `[BINARY] ${binaryFiles} binary files skipped.\r\n`;
        if (largeFiles) output += `[SIZE LIMIT] ${largeFiles} files larger than ${MAX_FILE_SIZE / 1024 / 1024} MB skipped.\r\n`;

        if (walkStats?.unreadableDirectories || unreadableFiles) {
            output += `[UNREADABLE] ${walkStats?.unreadableDirectories ?? 0} directories and ${unreadableFiles} files could not be read.\r\n`;
        }

        if (walkStats?.unreadableIgnoreFiles || walkStats?.invalidIgnoreFiles) {
            output += `[IGNORE WARNINGS] ${walkStats.unreadableIgnoreFiles} unreadable and ${walkStats.invalidIgnoreFiles} invalid ignore files.\r\n`;
        }

        if (all) output += "[ALL] Ignore filtering disabled; safety limits remain active.\r\n";

        checkpoint();

        return success(output, undefined, { prefix: header });
    } catch (error) {
        const output = `${call}[search error] ${error.message}\r\n`;

        return { ok: false, output, structuralPrefixChars: output.length, error: error.message };
    }
}

module.exports = { run };