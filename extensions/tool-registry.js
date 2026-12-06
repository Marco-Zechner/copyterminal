const { inspectToolDefinition, TOOL_PLATFORMS } = require("./tool-definition");

function createCandidate(entry, status, definition = null, diagnostics = entry.diagnostics) {
    return Object.freeze({
        entry,
        status,
        definition,
        diagnostics: Object.freeze([...diagnostics])
    });
}

function diagnostic(code, message, file = "extension.json") {
    return Object.freeze({ code, message, file });
}

async function validateCandidate(entry, platform) {
    if (entry.status !== "metadata-ready") {
        return createCandidate(entry, entry.status);
    }

    let definition;

    try {
        definition = await inspectToolDefinition(entry);
    } catch (error) {
        return createCandidate(entry, "invalid-definition", null, [
            ...entry.diagnostics,
            diagnostic(error.code || "INVALID_TOOL_DEFINITION", error.message, error.file || "extension.json")
        ]);
    }

    if (!definition.platforms.includes(platform)) {
        return createCandidate(entry, "platform-unavailable", definition, [
            ...entry.diagnostics,
            diagnostic("TOOL_PLATFORM_UNAVAILABLE", `Tool is unavailable on platform: ${platform}.`)
        ]);
    }

    return createCandidate(entry, "definition-ready", definition);
}

// A registry snapshot describes discovered and validated tool candidates.
// It is not an executable registry, does not authorize implementations,
// and must never be treated as evidence of user approval.
async function buildToolRegistrySnapshot(catalog, { platform = process.platform } = {}) {
    if (!catalog || catalog.kind !== "tools" || !Array.isArray(catalog.entries)
        || typeof catalog.complete !== "boolean") {
        throw new Error("Expected a tools extension catalog.");
    }

    if (!TOOL_PLATFORMS.includes(platform)) {
        throw new Error(`Unsupported tool registry platform: ${platform}`);
    }

    const entries = [];

    if (catalog.complete) {
        for (const entry of catalog.entries) {
            entries.push(await validateCandidate(entry, platform));
        }
    }

    return Object.freeze({
        root: catalog.root,
        canonicalRoot: catalog.canonicalRoot,
        status: catalog.status,
        complete: catalog.complete,
        platform,
        entries: Object.freeze(entries),
        diagnostics: Object.freeze([...catalog.diagnostics])
    });
}

module.exports = { buildToolRegistrySnapshot };