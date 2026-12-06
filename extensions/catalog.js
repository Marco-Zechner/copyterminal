const { discoverExtensionRoot } = require("./discovery");
const { validateExtensionCandidate } = require("./metadata");
const { RESERVED_TOOL_IDS, isReservedToolId } = require("./tool-names");

function classifyEntries(validated) {
    const groups = new Map();

    for (const entry of validated) {
        if (entry.status !== "metadata-ready") continue;

        const identity = `${entry.kind}:${entry.manifest.id}`;

        if (!groups.has(identity)) {
            groups.set(identity, []);
        }

        groups.get(identity).push(entry);
    }

    return Object.freeze(validated.map(entry => {
        if (entry.status !== "metadata-ready") {
            return Object.freeze({ ...entry, identity: null });
        }

        const identity = `${entry.kind}:${entry.manifest.id}`;
        const group = groups.get(identity);
        const diagnostics = [...entry.diagnostics];

        const reserved = entry.kind === "tools" && isReservedToolId(entry.manifest.id);
        const conflicting = group.length > 1;

        if (reserved) {
            diagnostics.push(Object.freeze({
                code: "RESERVED_ID",
                file: "extension.json",
                message: `Tool ID "${entry.manifest.id}" is reserved by CopyTerminal.`
            }));
        }

        if (conflicting) {
            const locations = Object.freeze(group.map(other => other.relativePath));

            diagnostics.push(Object.freeze({
                code: "DUPLICATE_ID",
                file: "extension.json",
                message: `Multiple extensions declare identity "${identity}".`,
                locations
            }));
        }

        return Object.freeze({
            ...entry,
            identity,
            status: reserved ? "reserved" : conflicting ? "conflict" : "metadata-ready",
            diagnostics: Object.freeze(diagnostics)
        });
    }));
}

async function buildExtensionCatalog(kind, root, options = {}) {
    const discovery = await discoverExtensionRoot(kind, root, options);
    const validated = [];

    if (discovery.complete) {
        for (const candidate of discovery.candidates) {
            validated.push(await validateExtensionCandidate(candidate));
        }
    }

    const entries = classifyEntries(validated);

    return Object.freeze({
        kind: discovery.kind,
        root: discovery.root,
        canonicalRoot: discovery.canonicalRoot,
        status: discovery.status,
        complete: discovery.complete,
        entries,
        diagnostics: discovery.diagnostics,
        statistics: discovery.statistics
    });
}

module.exports = {
    RESERVED_TOOL_IDS,
    buildExtensionCatalog
};