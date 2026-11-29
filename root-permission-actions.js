function createRootPermissionActions({
    config, authorization, chooseDirectory, isClosing = () => false
}) {
    function ensureAvailable() {
        if (isClosing()) {
            throw new Error("CopyTerminal is closing.");
        }
    }

    function load() {
        return { ok: true, ...authorization.list() };
    }

    async function addPermanent() {
        ensureAvailable();

        // The destination originates exclusively from the native
        // directory picker, not from an Agent or renderer argument.
        const directory = await chooseDirectory();

        ensureAvailable();

        if (directory === null || directory === undefined) {
            return { ...load(), cancelled: true };
        }

        config.add(directory);

        return load();
    }

    function remove(scope, directory) {
        ensureAvailable();

        if (scope === "permanent") {
            config.remove(directory);
        } else if (scope === "temporary") {
            authorization.revokeTemporary(directory);
        } else {
            throw new Error("Unknown root authorization scope.");
        }

        return load();
    }

    return Object.freeze({ load, addPermanent, remove });
}

module.exports = { createRootPermissionActions };