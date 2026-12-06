const fs = require("node:fs");
const path = require("node:path");

const { validateManifest } = require("./metadata");
const { verifyDirectory } = require("./file-reader");
const { validateToolDefinition } = require("./tool-definition");
const { isReservedToolId } = require("./tool-names");
const { isDeepStrictEqual } = require("node:util");
const { captureToolSettings, buildCombinedToolCatalog, buildCombinedToolRegistry } = require("./tool-catalog");

function createStarterFiles(id) {
    if (typeof id !== "string" || id.length > 64
        || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
        throw new Error("Invalid tool ID. Expected a portable lowercase tool name.");
    }

    if (isReservedToolId(id)) {
        throw new Error(`Tool ID "${id}" is reserved by CopyTerminal.`);
    }

    if (/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) {
        throw new Error("Tool ID is not a portable directory name.");
    }

    const manifest = {
        version: 1,
        kind: "tools",
        id,
        definition: {
            description: `Starter implementation for ${id}.`,
            runtime: "node",
            entrypoint: "index.cjs",
            platforms: ["win32", "linux"],
            arguments: [
                {
                    name: "message",
                    type: "string",
                    required: true,
                    description: "Text to return."
                }
            ],
            payload: "none"
        }
    };

    validateManifest(manifest, "tools");
    validateToolDefinition(manifest.definition);

    const implementation = [
        'module.exports = ({ args }) => ({',
        '    ok: true,',
        '    output: args.message + "\\n"',
        '});',
        ''
    ].join("\n");

    const help = [
        `# ${id}`,
        "",
        "Starter tool that returns the supplied message.",
        "",
        "## Arguments",
        "",
        "- message: Required string.",
        "",
        "No fenced payload is accepted.",
        "",
        "## Example",
        "",
        `    ~~:${id} message="Hello"`,
        "",
        "This starter can be modified using CopyTerminal's existing file tools",
        "after the user authorizes its directory as a project root.",
        "",
        "A valid implementation is not automatically authorized for execution.",
        ""
    ].join("\n");

    return Object.freeze([
        Object.freeze({ name: "index.cjs", content: implementation }),
        Object.freeze({ name: "help.md", content: help }),
        Object.freeze({
            name: "extension.json",
            content: JSON.stringify(manifest, null, 4) + "\n"
        })
    ]);
}

function assertCurrentRoot(config, expectedRoot) {
    const current = config.load().roots.tools;

    if (typeof expectedRoot !== "string" || !path.isAbsolute(expectedRoot)
        || expectedRoot.includes("\0")) {
        throw new Error("Tool creation requires the expected absolute Tools root.");
    }

    if (current !== expectedRoot) {
        throw new Error("Configured Tools root changed. Refresh extension locations before creating a tool.");
    }

    return current;
}

function assertOrdinaryDirectory(directory) {
    const info = fs.lstatSync(directory);

    if (!info.isDirectory() || info.isSymbolicLink()
        || path.relative(directory, fs.realpathSync.native(directory)) !== "") {
        throw new Error("Tool creation requires an ordinary, non-redirected directory.");
    }
}

function createToolAuthoring({ config }) {
    if (!config || typeof config.load !== "function") {
        throw new Error("Tool authoring requires extension configuration.");
    }

    async function createStarter(request, context = {}) {
        if (!request || typeof request !== "object" || Array.isArray(request)
            || Object.keys(request).length !== 2
            || !Object.hasOwn(request, "id") || !Object.hasOwn(request, "expectedRoot")) {
            throw new Error("Expected a tool ID and expected Tools root.");
        }

        const { id, expectedRoot } = request;
        const files = createStarterFiles(id);

        function checkpoint() {
            context.checkpoint?.();
            context.signal?.throwIfAborted();
        }

        checkpoint();

        const root = assertCurrentRoot(config, expectedRoot);
        const settings = captureToolSettings(config);

        function assertLocations() {
            assertCurrentRoot(config, expectedRoot);
            if (!isDeepStrictEqual(captureToolSettings(config), settings)) {
                throw new Error("Configured extension locations changed during tool creation.");
            }
        }

        // Creating a configured storage root remains a separate explicit
        // management operation. Authoring never creates a missing root.
        await verifyDirectory(root);

        const catalog = await buildCombinedToolCatalog(settings, { checkpoint, signal: context.signal });

        if (!catalog.complete || catalog.status !== "ready") {
            throw new Error("Cannot create a tool in an unavailable or incomplete Tools catalog.");
        }

        if (catalog.entries.some(entry => entry.manifest?.id === id)) {
            throw new Error(`Tool ID "${id}" already exists in the configured Tools or Skills catalog.`);
        }

        checkpoint();

        assertLocations();
        assertOrdinaryDirectory(root);

        const directory = path.join(root, id);

        // Exclusive, non-recursive creation. An existing file, directory,
        // link or junction cannot be reused or overwritten.
        fs.mkdirSync(directory, { mode: 0o700 });

        try {
            for (const file of files) {
                checkpoint();
                assertLocations();
                assertOrdinaryDirectory(directory);

                // All files are new. In particular, never replace an
                // extension manifest that appeared during creation.
                fs.writeFileSync(path.join(directory, file.name), file.content, {
                    encoding: "utf8", flag: "wx", mode: 0o600
                });
            }

            checkpoint();

            const registry = await buildCombinedToolRegistry(settings, { checkpoint, signal: context.signal });

            checkpoint();
            assertLocations();
            assertOrdinaryDirectory(directory);

            const candidate = registry.entries.find(item =>
                path.relative(directory, item.entry.directory) === "");

            if (!registry.complete || !candidate || candidate.status !== "definition-ready"
                || candidate.entry.manifest?.id !== id) {
                const details = candidate?.diagnostics.map(item => item.message).join("; ");

                throw new Error(`Created bundle failed validation.${details ? " " + details : ""}`);
            }

            return Object.freeze({
                id,
                directory,
                files: Object.freeze(files.map(file => file.name)),
                status: "definition-ready"
            });
        } catch (error) {
            // Authoring is not a transaction. Preserve files for inspection
            // and repair rather than deleting a directory that another
            // process may already have modified.
            throw new Error(
                `Tool creation did not complete successfully. Inspect the retained directory "${directory}". ${error.message}`,
                { cause: error }
            );
        }
    }

    return Object.freeze({ createStarter });
}

module.exports = { createToolAuthoring, createStarterFiles };