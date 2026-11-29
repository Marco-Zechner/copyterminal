const { resolveDirectory } = require("./root-config");
const { isAbsoluteDirectoryPath } = require("./allowed-roots");

function createRootSession({ rootConfig, authorization, startupRoot }) {
    if (!rootConfig || !authorization) {
        throw new Error("Root configuration and authorization are required.");
    }

    // Startup selection intentionally creates no temporary authorization.
    let current = rootConfig.load(startupRoot);

    function load() {
        return { ...current };
    }

    function selectManual(value) {
        // Preserve the existing manual root input behavior, including
        // canonical resolution of manually entered relative paths.
        const canonical = resolveDirectory(value);

        const selected = authorization.grantTemporary(canonical, root => {
            rootConfig.save(root);
        });

        current = {
            path: selected,
            source: "saved",
            warning: null
        };

        return selected;
    }

    function applySwitch(root) {
        // Internal notification of an already authorized transition.
        // This method is not exposed as a renderer IPC operation.
        if (!isAbsoluteDirectoryPath(root)) {
            throw new Error("Invalid execution root transition.");
        }

        current = {
            path: root,
            source: "agent",
            warning: null
        };

        return root;
    }

    return Object.freeze({ load, selectManual, applySwitch });
}

module.exports = { createRootSession };