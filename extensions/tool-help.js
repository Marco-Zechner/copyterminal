const { TextDecoder } = require("node:util");

const { readVerifiedFile } = require("./file-reader");
const { validateToolDefinition } = require("./tool-definition");
const { isReservedToolId } = require("./tool-names");

const MAX_TOOL_HELP_BYTES = 256 * 1024;
const MAX_DOCUMENTATION_BYTES = 4 * 1024 * 1024;

function renderDocumentation(id, definition, content) {
    return [
        `# ${id} - Dynamic tool`,
        "",
        "## Validated invocation definition",
        "",
        "The following declarative definition is authoritative for argument names, types, defaults and payload requirements.",
        "",
        "```json",
        JSON.stringify(definition, null, 4),
        "```",
        "",
        "## Tool-provided documentation",
        "",
        "The following text was supplied by the tool bundle. It describes intended behavior; it does not establish execution authorization or implementation correctness.",
        "",
        content
    ].join("\n");
}

// The supplied IDs are an explicit selection by the caller, not an
// authorization decision. Production callers must apply the trust policy
// before selecting tools for the executable Help registry.
async function createToolHelpSnapshot(snapshot, { toolIds, checkpoint, signal } = {}) {
    if (!snapshot || !Array.isArray(snapshot.entries) || typeof snapshot.complete !== "boolean") {
        throw new Error("Expected a validated tool registry snapshot.");
    }

    if (snapshot.platform !== process.platform) {
        throw new Error("Tool documentation snapshot must match the current platform.");
    }

    if (!Array.isArray(toolIds) || toolIds.some(id => typeof id !== "string")) {
        throw new Error("Tool documentation requires an explicit array of selected tool IDs.");
    }

    if (new Set(toolIds).size !== toolIds.length) {
        throw new Error("Duplicate selected tool IDs.");
    }

    if (!snapshot.complete && toolIds.length) {
        throw new Error("Cannot select documentation from an incomplete tool registry.");
    }

    function check() {
        checkpoint?.();
        signal?.throwIfAborted();
    }

    check();

    const documentation = new Map();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let totalBytes = 0;

    for (const id of toolIds) {
        check();

        if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) || id.length > 64 || isReservedToolId(id)) {
            throw new Error(`Invalid or reserved dynamic documentation name: ${id}`);
        }

        const matching = snapshot.entries.filter(candidate => candidate.entry.manifest?.id === id);

        if (matching.length !== 1) {
            throw new Error(`Expected exactly one tool candidate for documentation: ${id}`);
        }

        const candidate = matching[0];

        if (candidate.status !== "definition-ready" || !candidate.definition
            || candidate.entry.status !== "metadata-ready") {
            throw new Error(`Tool is not definition-ready for documentation: ${id}`);
        }

        const definition = validateToolDefinition(candidate.definition);

        const bytes = await readVerifiedFile(candidate.entry.directory, "help.md", MAX_TOOL_HELP_BYTES);

        check();

        const rendered = renderToolHelpBytes(id, definition, bytes, { decoder });

        totalBytes += Buffer.byteLength(rendered, "utf8");

        if (totalBytes > MAX_DOCUMENTATION_BYTES) {
            throw new Error("Selected tool documentation exceeds the aggregate byte limit.");
        }

        documentation.set(id, rendered);
    }

    check();

    return documentation;
}

// Render documentation from already verified bytes. Production
// authorization supplies the matching fingerprint inventory entry.
function renderToolHelpBytes(id, definition, bytes, {
    expectedEntry, decoder = new TextDecoder("utf-8", { fatal: true })
} = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_TOOL_HELP_BYTES) {
        throw new Error(`Tool documentation exceeds its byte limit: ${id}`);
    }

    if (expectedEntry !== undefined) {
        const { createHash } = require("node:crypto");
        const digest = createHash("sha256").update(bytes).digest("hex");

        if (!expectedEntry || expectedEntry.path !== "help.md"
            || expectedEntry.type !== "file"
            || expectedEntry.size !== bytes.length
            || expectedEntry.sha256 !== digest) {
            throw new Error(`Tool documentation changed during bundle verification: ${id}`);
        }
    }

    let content;

    try {
        content = decoder.decode(bytes);
    } catch {
        throw new Error(`Tool documentation is not valid UTF-8: ${id}`);
    }

    if (!content.trim() || content.includes("\0")) {
        throw new Error(`Tool documentation must contain nonempty text: ${id}`);
    }

    return renderDocumentation(id, definition, content);
}

module.exports = {
    MAX_TOOL_HELP_BYTES,
    MAX_DOCUMENTATION_BYTES,
    createToolHelpSnapshot,
    renderToolHelpBytes
};