const { parse } = require("./parser");
const { toolNames } = require("./tools/registry");

const registeredTools = new Set(toolNames);
const MAX_SOURCE_LENGTH = 1024 * 1024;
const MAX_DIAGNOSTICS = 100;

function diagnoseAgent(source) {
    if (typeof source !== "string") {
        return { ok: false, error: "Diagnostic input must be text." };
    }

    if (source.length > MAX_SOURCE_LENGTH) {
        return {
            ok: false,
            error: `Live Agent validation is limited to ${MAX_SOURCE_LENGTH.toLocaleString()} source characters.`
        };
    }

    // An empty editor is not treated as an incomplete Agent batch until
    // the user begins entering actual input.
    if (!source.trim()) {
        return { ok: true, diagnostics: [], omitted: 0 };
    }

    const result = parse(source, registeredTools);

    if (!result.ok) {
        return {
            ok: true,
            diagnostics: [{
                severity: "error",
                code: result.code ?? "AGENT_SYNTAX",
                message: result.error,
                start: result.startOffset,
                end: result.endOffset
            }],
            omitted: 0
        };
    }

    const diagnostics = [];
    let omitted = 0;

    for (const module of result.modules) {
        if (module.type !== "unknown") continue;

        if (diagnostics.length >= MAX_DIAGNOSTICS) {
            omitted++;
            continue;
        }

        const content = source.slice(module.sourceStart, module.sourceEnd);
        const first = content.search(/\S/);

        if (first < 0) continue;

        diagnostics.push({
            severity: "warning",
            code: "AGENT_UNKNOWN_CONTENT",
            message: "Unknown content inside the Agent batch. This content will not be executed.",
            start: module.sourceStart + first,
            end: module.sourceStart + content.trimEnd().length
        });
    }

    return { ok: true, diagnostics, omitted };
}

module.exports = {
    diagnoseAgent,
    MAX_SOURCE_LENGTH,
    MAX_DIAGNOSTICS
};