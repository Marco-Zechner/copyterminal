const { parse } = require("./parser");
const { toolNames } = require("./tools/registry");
const { describePlatform } = require("../shell/runtime-metadata");

const registeredTools = new Set(toolNames);
const MAX_SOURCE_LENGTH = 1024 * 1024;
const MAX_DIAGNOSTICS = 100;

function diagnoseAgent(source, { platform = process.platform, definitions = new Map() } = {}) {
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

    const result = parse(source, registeredTools, definitions);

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

    const profile = describePlatform(platform);

    function addWarning(warning) {
        if (diagnostics.length >= MAX_DIAGNOSTICS) omitted++;
        else diagnostics.push({ severity: "warning", ...warning });
    }

    for (const module of result.modules) {
        if (module.type !== "unknown" && module.type !== profile.unavailableScriptTool) continue;

        const content = source.slice(module.sourceStart, module.sourceEnd);

        if (module.type === profile.unavailableScriptTool) {
            const header = /^[ \t\uFEFF]*\\?(~~:(?:pwsh|bash))(?=[ \t\\\r\n]|$)/i.exec(content);

            if (!header || header[1].slice(3).toLowerCase() !== module.type) continue;

            const start = module.sourceStart + header[0].indexOf(header[1]);
            const platformName = platform === "linux" ? "Linux" : "Windows";

            addWarning({
                code: "AGENT_PLATFORM_UNAVAILABLE",
                message: `${module.type} is unavailable on ${platformName}. Use ${profile.nativeScriptTool} for native scripts. Execution follows the section error policy.`,
                start, end: start + header[1].length
            });

            continue;
        }

        const first = content.search(/\S/);

        if (first < 0) continue;

        addWarning({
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