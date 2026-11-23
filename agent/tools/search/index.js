const fs = require("node:fs");
const path = require("node:path");
const { resolveFile, toolCall } = require("../file-utils");

const SCAN_LIMIT = 50000;
const MAX_FILE_SIZE = 5 * 1024 * 1024;

const IGNORED_DIRS = new Set([
    ".git",
    "node_modules"
]);

function run(args, context) {
    const query = String(args.query ?? "");
    const regexMode = args.regex === true || String(args.regex).toLowerCase() === "true";
    const caseSensitive = args.caseSensitive === true || String(args.caseSensitive).toLowerCase() === "true";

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
        `depth=${depth}`
    ].join(" "));

    try {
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

        const root = resolveFile(args.path, context.cwd);

        if (!fs.existsSync(root)) throw new Error(`Path not found: ${args.path}`);

        const rootStats = fs.statSync(root);
        const files = [];

        let scannedEntries = 0;
        let scanTruncated = false;
        let depthOmittedFiles = 0;
        let deepestDepth = 0;
        let ignoredDirectories = 0;
        let unreadableDirectories = 0;

        function walk(directory, relativeDirectory, currentDepth) {
            let entries;

            try {
                entries = fs.readdirSync(directory, { withFileTypes: true });
            } catch {
                unreadableDirectories++;
                return;
            }

            entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

            for (const entry of entries) {
                if (scanTruncated) break;

                if (scannedEntries >= SCAN_LIMIT) {
                    scanTruncated = true;
                    break;
                }

                scannedEntries++;

                const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
                const absolute = path.join(directory, entry.name);
                const entryDepth = currentDepth + 1;

                deepestDepth = Math.max(deepestDepth, entryDepth);

                if (entry.isSymbolicLink()) continue;

                if (entry.isDirectory()) {
                    if (IGNORED_DIRS.has(entry.name)) {
                        ignoredDirectories++;
                        continue;
                    }

                    walk(absolute, relative, entryDepth);
                } else if (entry.isFile()) {
                    if (entryDepth <= depth) {
                        files.push({ absolute, relative });
                    } else {
                        depthOmittedFiles++;
                    }
                }
            }
        }

        if (rootStats.isFile()) {
            files.push({ absolute: root, relative: path.basename(root) });
        } else if (rootStats.isDirectory()) {
            walk(root, "", 0);
        } else {
            throw new Error("Path is not a regular file or directory.");
        }

        const selectedFiles = files.slice(0, maxFiles);
        const omittedFiles = Math.max(0, files.length - selectedFiles.length);

        const results = [];
        let totalMatches = 0;
        let scannedFiles = 0;
        let binaryFiles = 0;
        let largeFiles = 0;
        let unreadableFiles = 0;

        for (const file of selectedFiles) {
            scannedFiles++;

            try {
                const stat = fs.statSync(file.absolute);

                if (stat.size > MAX_FILE_SIZE) {
                    largeFiles++;
                    continue;
                }

                const buffer = fs.readFileSync(file.absolute);

                if (buffer.subarray(0, Math.min(buffer.length, 8192)).includes(0)) {
                    binaryFiles++;
                    continue;
                }

                const text = buffer.toString("utf8");
                const lines = text.split(/\r\n|\r|\n/);

                for (let i = 0; i < lines.length; i++) {
                    if (!matches(lines[i])) continue;

                    totalMatches++;

                    if (results.length < maxEntries) {
                        const from = Math.max(0, i - linesAround);
                        const to = Math.min(lines.length - 1, i + linesAround);

                        results.push({
                            file: file.relative,
                            line: i + 1,
                            lines: lines.slice(from, to + 1),
                            from: from + 1,
                            matchIndex: i - from
                        });
                    }
                }
            } catch {
                unreadableFiles++;
            }
        }

        let output = call;
        output += `ROOT ${JSON.stringify(args.path)}\r\n`;
        output += `SEARCH ${JSON.stringify(query)} (${regexMode ? "regex" : "literal"}, ${caseSensitive ? "case-sensitive" : "case-insensitive"})\r\n\r\n`;

        if (!results.length) {
            output += "[NO MATCHES] No matching lines found in the scanned files.\r\n";
        } else {
            for (const result of results) {
                output += `FILE ${JSON.stringify(result.file)}:${result.line}\r\n`;

                for (let i = 0; i < result.lines.length; i++) {
                    const lineNumber = result.from + i;
                    const marker = i === result.matchIndex ? ">" : " ";
                    output += `${marker} ${String(lineNumber).padStart(5)} | ${result.lines[i]}\r\n`;
                }

                output += "\r\n";
            }
        }

        output += "SUMMARY\r\n";
        output += `  Files searched: ${scannedFiles}/${files.length}${scanTruncated ? "+" : ""}\r\n`;
        output += `  Matches found: ${totalMatches}\r\n`;
        output += `  Matches displayed: ${results.length}\r\n`;

        if (totalMatches > results.length) {
            output += `[ENTRY LIMIT] ${totalMatches - results.length} additional matches omitted (maxEntries=${maxEntries}).\r\n`;
        }

        if (omittedFiles) {
            output += `[FILE LIMIT] ${omittedFiles} discovered files not searched (maxFiles=${maxFiles}).\r\n`;
        }

        if (depthOmittedFiles) {
            output += `[DEPTH LIMIT] ${depthOmittedFiles} files below depth=${depth} omitted; deepest discovered depth=${deepestDepth}.\r\n`;
        }

        if (scanTruncated) {
            output += `[SCAN LIMIT] Stopped after ${scannedEntries} filesystem entries. File and depth counts are lower bounds; additional entries may exist.\r\n`;
        }

        if (binaryFiles) output += `[BINARY] ${binaryFiles} binary files skipped.\r\n`;
        if (largeFiles) output += `[SIZE LIMIT] ${largeFiles} files larger than ${MAX_FILE_SIZE / 1024 / 1024} MB skipped.\r\n`;
        if (ignoredDirectories) output += `[IGNORED] ${ignoredDirectories} .git/node_modules directories skipped.\r\n`;
        if (unreadableDirectories || unreadableFiles) {
            output += `[UNREADABLE] ${unreadableDirectories} directories and ${unreadableFiles} files could not be read.\r\n`;
        }

        return output;
    } catch (error) {
        return `${call}[search error] ${error.message}\r\n`;
    }
}

module.exports = { run };
