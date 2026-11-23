const fs = require("node:fs");
const path = require("node:path");
const { resolveFile, toolCall } = require("../file-utils");

const SCAN_LIMIT = 50000;

function formatSize(bytes) {
    if (bytes === null || bytes === undefined) return "?";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function countNodes(nodes) {
    let count = 0;

    for (const node of nodes) {
        count++;
        if (node.type === "dir") count += countNodes(node.children);
    }

    return count;
}

function flattenNodes(nodes, result = []) {
    for (const node of nodes) {
        result.push(node);
        if (node.type === "dir") flattenNodes(node.children, result);
    }

    return result;
}

function deepestDepth(nodes) {
    let deepest = 0;

    for (const node of nodes) {
        deepest = Math.max(deepest, node.depth);
        if (node.type === "dir") deepest = Math.max(deepest, deepestDepth(node.children));
    }

    return deepest;
}

function run(args, context) {
    const depth = args.depth === undefined ? 3 : Number(args.depth);
    const maxEntries = args.maxEntries === undefined ? 150 : Number(args.maxEntries);
    const regexSource = args.regex ?? "";

    const callArgs = [
        `path=${JSON.stringify(args.path ?? "")}`,
        `depth=${depth}`,
        `maxEntries=${maxEntries}`,
        ...(regexSource ? [`regex=${JSON.stringify(regexSource)}`] : [])
    ].join(" ");

    const call = toolCall("tree", callArgs);

    try {
        if (!args.path) throw new Error("Missing path argument.");
        if (!Number.isInteger(depth) || depth < 0) throw new Error("depth must be a non-negative integer.");
        if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("maxEntries must be a positive integer.");

        const regex = regexSource ? new RegExp(regexSource) : null;

        function matchesRegex(value) {
            if (!regex) return true;
            regex.lastIndex = 0;
            return regex.test(value);
        }

        const root = resolveFile(args.path, context.cwd);

        if (!fs.existsSync(root)) throw new Error(`Path not found: ${args.path}`);

        const stats = fs.statSync(root);
        const displayRoot = String(args.path).replace(/\\/g, "/");

        if (stats.isFile()) {
            if (regex && !matchesRegex(path.basename(root))) {
                return call + `[NO MATCHES] ${JSON.stringify(displayRoot)} does not match the regex.\r\n`;
            }

            return call + `ROOT ${JSON.stringify(displayRoot)}\r\nFILE ${JSON.stringify(path.basename(root))} (${formatSize(stats.size)})\r\n`;
        }

        if (!stats.isDirectory()) throw new Error("Path is neither a file nor a directory.");

        let scannedEntries = 0;
        let scanTruncated = false;
        let unreadableCount = 0;

        function scanDirectory(absolutePath, relativePath, directoryDepth, inheritedMatch) {
            let entries;

            try {
                entries = fs.readdirSync(absolutePath, { withFileTypes: true });
            } catch (error) {
                unreadableCount++;

                return {
                    nodes: [{
                        type: "error",
                        name: relativePath || ".",
                        relativePath,
                        depth: directoryDepth,
                        message: error.code || error.message
                    }],
                    incomplete: true
                };
            }

            entries.sort((a, b) => {
                const aDir = a.isDirectory() ? 0 : 1;
                const bDir = b.isDirectory() ? 0 : 1;

                return aDir - bDir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
            });

            const nodes = [];
            let incomplete = false;

            for (const entry of entries) {
                if (scanTruncated) {
                    incomplete = true;
                    break;
                }

                if (scannedEntries >= SCAN_LIMIT) {
                    scanTruncated = true;
                    incomplete = true;
                    break;
                }

                scannedEntries++;

                const relative = relativePath ? `${relativePath}/${entry.name}` : entry.name;
                const absolute = path.join(absolutePath, entry.name);
                const entryDepth = directoryDepth + 1;
                const included = !regex || inheritedMatch || matchesRegex(relative);

                if (entry.isDirectory()) {
                    const child = scanDirectory(absolute, relative, entryDepth, included);

                    if (child.incomplete) incomplete = true;

                    if (included || child.nodes.length || child.incomplete) {
                        nodes.push({
                            type: "dir",
                            name: entry.name,
                            relativePath: relative,
                            depth: entryDepth,
                            children: child.nodes,
                            incomplete: child.incomplete
                        });
                    }
                } else if (included) {
                    if (entry.isSymbolicLink()) {
                        nodes.push({ type: "link", name: entry.name, depth: entryDepth });
                    } else if (entry.isFile()) {
                        let size = null;

                        try {
                            size = fs.statSync(absolute).size;
                        } catch {}

                        nodes.push({ type: "file", name: entry.name, depth: entryDepth, size });
                    } else {
                        nodes.push({ type: "other", name: entry.name, depth: entryDepth });
                    }
                }
            }

            return { nodes, incomplete: incomplete || scanTruncated };
        }

        const scanned = scanDirectory(root, "", 0, false);
        const allNodes = flattenNodes(scanned.nodes);
        const visibleNodes = allNodes.filter(node => node.depth <= depth);
        const hiddenByDepth = allNodes.filter(node => node.depth > depth);
        const deepest = deepestDepth(scanned.nodes);
        const displayed = visibleNodes.slice(0, maxEntries);
        const omittedByEntries = Math.max(0, visibleNodes.length - displayed.length);

        let output = call + `ROOT ${JSON.stringify(displayRoot)}/\r\n`;

        for (const node of displayed) {
            const indent = "  ".repeat(Math.max(0, node.depth - 1));
            let line = "";

            switch (node.type) {
                case "dir": {
                    line = `DIR ${JSON.stringify(node.name)}/`;

                    if (node.depth === depth && node.children.length) {
                        const deeperCount = countNodes(node.children);
                        const deeperLevels = deepestDepth(node.children) - node.depth;
                        line += ` [+${scanTruncated ? "at least " : ""}${deeperCount} entries, +${deeperLevels} levels]`;
                    }

                    if (node.incomplete) line += " [scan incomplete]";
                    break;
                }
                case "file":
                    line = `FILE ${JSON.stringify(node.name)} (${formatSize(node.size)})`;
                    break;
                case "link":
                    line = `LINK ${JSON.stringify(node.name)} [not followed]`;
                    break;
                case "error":
                    line = `ERROR ${JSON.stringify(node.name)} (${node.message})`;
                    break;
                default:
                    line = `OTHER ${JSON.stringify(node.name)}`;
                    break;
            }

            output += indent + line + "\r\n";
        }

        if (!allNodes.length && !scanTruncated) {
            output += regex ? `[NO MATCHES] No entries matched ${JSON.stringify(regexSource)}.\r\n` : "[EMPTY] Directory is empty.\r\n";
        }

        if (hiddenByDepth.length) {
            const prefix = scanTruncated ? "at least " : "";
            output += `[DEPTH LIMIT] ${prefix}${hiddenByDepth.length} entries below depth=${depth} omitted; deepest discovered depth=${deepest} (+${Math.max(0, deepest - depth)} levels).\r\n`;
        } else if (scanTruncated) {
            output += `[DEPTH LIMIT] Unknown; deeper content may exist beyond the scanned portion.\r\n`;
        }

        if (omittedByEntries) {
            output += `[ENTRY LIMIT] ${scanTruncated ? "At least " : ""}${omittedByEntries} entries within depth<=${depth} omitted (maxEntries=${maxEntries}).\r\n`;
        }

        if (scanTruncated) {
            output += `[SCAN LIMIT] Stopped after ${scannedEntries} filesystem entries. Counts are lower bounds; additional entries may exist.\r\n`;
        }

        if (unreadableCount) {
            output += `[UNREADABLE] ${unreadableCount} directories could not be read.\r\n`;
        }

        return output;
    } catch (error) {
        return `${call}[tree error] ${error.message}\r\n`;
    }
}

module.exports = { run };
