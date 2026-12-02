const { enumerate } = require("../execution-identity");
const { normalizeSectionConfig } = require("../section-config");
const { getTool } = require("./registry");

function buildExecutionPlan(modules) {
    if (!Array.isArray(modules)) {
        throw new TypeError("Invalid Hotfix module list.");
    }

    const sections = [];
    let section = null;
    let requestedToolCalls = 0;

    for (const invocation of enumerate(modules)) {
        const { kind, id, module, moduleIndex, implicit } = invocation;

        if (kind === "section") {
            section = {
                id, moduleIndex, implicit,
                settings: normalizeSectionConfig(module?.args ?? {}),
                items: []
            };

            sections.push(section);
            continue;
        }

        if (kind !== "tool" || !section) {
            throw new Error("Unrecognized Hotfix execution content.");
        }

        getTool(module.type);

        section.items.push({ id, moduleIndex, module });
        requestedToolCalls++;
    }

    return { sections, requestedToolCalls };
}

module.exports = { buildExecutionPlan };