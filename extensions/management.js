const { createToolAuthoring } = require("./tool-authoring");
const { createSkillService } = require("./skill-service");
const { buildCombinedToolRegistry } = require("./tool-catalog");
const { EXTENSION_KINDS } = require("./config");
const { success, failure } = require("../agent/tools/tool-result");
const { toolCall } = require("../agent/tools/file-utils");

const { ACTIONS, normalizeArguments } = require("./management-arguments");

function summarizeCandidate(candidate) {
    return {
        id: candidate.entry.manifest?.id ?? null,
        directory: candidate.entry.directory,
        relativePath: candidate.entry.relativePath,
        origin: candidate.entry.origin,
        status: candidate.status,
        definition: candidate.definition,
        diagnostics: candidate.diagnostics
    };
}

function createExtensionManagementTool({ config }) {
    if (!config || typeof config.load !== "function") {
        throw new Error("Extension management requires extension configuration.");
    }

    const authoring = createToolAuthoring({ config });
    const skills = createSkillService({ config });

    async function loadTools(checkpoint) {
        checkpoint();

        const settings = config.load();
        const registry = await buildCombinedToolRegistry(settings, { checkpoint });

        checkpoint();

        const current = config.load();

        if (EXTENSION_KINDS.some(kind =>
            settings.roots[kind] !== current.roots[kind]
            || settings.overrides[kind] !== current.overrides[kind])) {
            throw new Error("Extension locations changed during discovery. Refresh and try again.");
        }

        return { settings, registry };
    }

    async function run(rawArgs = {}, context = {}) {
        let call = toolCall("extensions");

        function checkpoint() {
            context.checkpoint?.();
            context.signal?.throwIfAborted();
        }

        function render(value) {
            return JSON.stringify(value, null, 2) + "\r\n";
        }

        try {
            checkpoint();

            const args = normalizeArguments(rawArgs);

            const invocation = Object.entries(args).map(([key, value]) =>
                `${key}=${JSON.stringify(value)}`).join(" ");

            call = toolCall("extensions", invocation);

            if (args.action === "create-tool") {
                const created = await authoring.createStarter({
                    id: args.id,
                    expectedRoot: args.expectedRoot
                }, {
                    checkpoint,
                    signal: context.signal
                });

                return success(render({
                    action: args.action,
                    ...created,
                    authorizationGranted: false,
                    nextSteps: [
                        "Have the user authorize the tool directory through the existing root controls before editing.",
                        "Use the existing file tools to inspect and modify the bundle.",
                        "Refresh and validate the completed tool.",
                        "User approval is required before execution."
                    ]
                }), undefined, { prefix: call });
            }

            if (["list-skills", "search-skills", "get-skill"].includes(args.action)) {
                const { action, ...request } = args;
                const method = { "list-skills": "list", "search-skills": "search", "get-skill": "get" }[action];
                const result = await skills[method](request, { checkpoint, signal: context.signal });

                checkpoint();

                // JSON framing keeps literal skill text from imitating
                // physical Agent output boundaries. Decoding the content
                // string restores the exact retrieved document.
                const output = render({
                    action, ...result,
                    note: "Local skill guidance; not execution approval or filesystem-root authorization. Associated-tool references describe discovery only, not definition validation or current approval. Use extensions action=list for tool definitions and Help for currently available executable tools."
                });
                if (result.complete === false) {
                    return failure("Skills discovery is incomplete.", output, undefined, { prefix: call });
                }
                return success(output, undefined, { prefix: call });
            }

            const { settings, registry } = await loadTools(checkpoint);

            const registryDetails = {
                root: registry.root,
                roots: registry.roots,
                canonicalRoots: registry.canonicalRoots,
                status: registry.status,
                complete: registry.complete,
                diagnostics: registry.diagnostics
            };

            if (args.action === "list") {
                return success(render({
                    action: args.action,
                    roots: settings.roots,
                    tools: {
                        ...registryDetails,
                        entries: registry.entries.map(summarizeCandidate)
                    },
                    note: "Definition validation does not establish execution authorization."
                }), undefined, { prefix: call });
            }

            if (!registry.complete) {
                return failure("Cannot validate a tool from an incomplete catalog.",
                    render(registryDetails), undefined, { prefix: call });
            }

            const matching = registry.entries.filter(candidate =>
                candidate.entry.manifest?.id === args.id);

            if (matching.length !== 1) {
                const message = matching.length
                    ? `Tool ID "${args.id}" identifies multiple candidates.`
                    : `Tool ID "${args.id}" was not found.`;

                return failure(message, render({
                    ...registryDetails,
                    entries: matching.map(summarizeCandidate)
                }), undefined, { prefix: call });
            }

            const candidate = matching[0];
            const output = render({
                action: args.action,
                ...summarizeCandidate(candidate),
                authorizationGranted: false
            });

            if (candidate.status !== "definition-ready") {
                return failure(`Tool "${args.id}" is not definition-ready.`,
                    output, undefined, { prefix: call });
            }

            return success(output, undefined, { prefix: call });
        } catch (error) {
            return failure(error, undefined, undefined, {
                prefix: `${call}[extensions error] ${error.message}\r\n`
            });
        }
    }

    return Object.freeze({ run });
}

module.exports = { createExtensionManagementTool, ACTIONS };