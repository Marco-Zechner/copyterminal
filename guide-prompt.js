const fs = require("node:fs");
const path = require("node:path");

const { toolNames, topicNames } = require("./agent/tools/registry");
const hotfixRegistry = require("./agent/hotfix/registry");
const { INVALID_MARKER } = require("./agent/protocol");
const { describePlatform, formatRuntimeMetadata } = require("./shell/runtime-metadata");

const GUIDE_PATH = path.join(__dirname, "prompts", "guide-prompt.md");

function buildGuidePrompt({ version, runtime } = {}) {
    if (typeof version !== "string" || !version.trim() || /[\r\n\0]/.test(version)) {
        throw new Error("Guide Prompt requires the running application version.");
    }

    if (!runtime || !["win32", "linux"].includes(runtime.platform)) {
        throw new Error("Guide Prompt requires supported runtime metadata.");
    }

    const profile = describePlatform(runtime.platform);
    const guide = fs.readFileSync(GUIDE_PATH, "utf8").replace(/\r\n?/g, "\n").trim();

    if (!guide) {
        throw new Error("Guide Prompt resource is empty.");
    }

    const lines = [
        "# CopyTerminal - Current application capabilities",
        "",
        `app-version: ${version}`,
        ...formatRuntimeMetadata(runtime),
        `Registered Agent tools: ${toolNames.join(", ")}`,
        `Platform-unavailable tools: ${profile.unavailableScriptTool}`,
        `Native script tool: ${profile.nativeScriptTool}`,
        "Available directives: section",
        `Documentation topics: ${topicNames.join(", ")}`,
        `Hotfix tools: ${hotfixRegistry.toolNames.join(", ")}`,
        `Agent invalidation marker: ${INVALID_MARKER}`,
        "",
        "These are built-in capabilities of the running application. Discover additional capabilities through current Help when available.",
        "Verify the project root and execution environment using current run metadata.",
        "",
        "---",
        "",
        guide
    ];

    return lines.join("\n") + "\n";
}

async function copyGuidePrompt({ version, runtime, copyText } = {}) {
    try {
        if (typeof copyText !== "function") {
            throw new Error("Guide Prompt requires the application clipboard service.");
        }

        const guide = buildGuidePrompt({ version, runtime });
        const result = await copyText(guide);

        if (result?.ok !== true) {
            throw new Error(result?.error || "Clipboard copy did not report success.");
        }

        return { ok: true };
    } catch (error) {
        return { ok: false, error: error?.message || String(error) };
    }
}

module.exports = { buildGuidePrompt, copyGuidePrompt };