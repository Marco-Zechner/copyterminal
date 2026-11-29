(() => {
    // Enumerate the same execution identities for both the backend
    // execution plan and the renderer's retained history snapshot.
    //
    // Module indices always refer to the complete parser module list,
    // including boundary text, unknown content and directives.

    function* enumerate(input) {
        if (!Array.isArray(input)) return;

        let sectionIndex = 0;
        let toolIndex = 0;
        let sectionId = null;

        for (let moduleIndex = 0; moduleIndex < input.length; moduleIndex++) {
            const module = input[moduleIndex];

            if (!module || module.type === "text") continue;

            if (module.type === "section") {
                sectionId = `agent-section-${++sectionIndex}`;

                yield {
                    kind: "section", id: sectionId, sectionId,
                    moduleIndex, module, implicit: false
                };

                continue;
            }

            const unknown = module.type === "unknown";

            if (unknown && !String(module.value ?? "").trim()) continue;

            if (sectionId === null) {
                sectionId = "agent-section-0";

                yield {
                    kind: "section", id: sectionId, sectionId,
                    moduleIndex: null, module: null, implicit: true
                };
            }

            yield {
                kind: unknown ? "unknown" : "tool",
                id: unknown ? null : `agent-tool-${++toolIndex}`,
                sectionId, moduleIndex, module, implicit: false
            };
        }
    }

    function getInputRange(invocation, source) {
        const module = invocation?.module;

        if (!module || typeof source !== "string") return null;

        const start = module.sourceStart;
        const end = module.sourceEnd;

        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
            || start < 0 || end <= start || end > source.length) {
            return null;
        }

        return { start, end };
    }

    const api = Object.freeze({ enumerate, getInputRange });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentExecutionIdentity = api;
})();