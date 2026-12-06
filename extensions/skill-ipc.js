// Manual Skills retrieval uses the same service as Agent invocations.
// It does not publish executable tools or create approval records.

function registerSkillIpc(ipcMain, { service, authorizeSender, assertIdle } = {}) {
    if (!ipcMain || typeof ipcMain.handle !== "function"
        || !service || !["list", "search", "get"].every(name => typeof service[name] === "function")
        || typeof authorizeSender !== "function" || typeof assertIdle !== "function") {
        throw new Error("Skills IPC requires application-owned services.");
    }

    let active = false;

    function frameFor(event) {
        const owner = authorizeSender(event);

        if (!owner?.frame || typeof owner.frame !== "object") {
            throw new Error("Skills retrieval requires an authorized main frame.");
        }

        return owner.frame;
    }

    const methods = Object.freeze({
        "skills:list": "list",
        "skills:search": "search",
        "skills:get": "get"
    });

    for (const [channel, method] of Object.entries(methods)) {
        ipcMain.handle(channel, async (event, request) => {
            try {
                const frame = frameFor(event);

                assertIdle();

                if (active) throw new Error("Another manual Skills retrieval is in progress.");

                active = true;

                try {
                    function checkpoint() {
                        assertIdle();

                        if (frameFor(event) !== frame) {
                            throw new Error("Requesting frame changed during Skills retrieval.");
                        }
                    }

                    checkpoint();

                    const result = await service[method](request, { checkpoint });

                    checkpoint();

                    // Descriptive document data only. No path, owner or
                    // History identifier supplied by a caller grants access.
                    return { ok: true, result };
                } finally {
                    active = false;
                }
            } catch (error) {
                return {
                    ok: false,
                    error: error?.message || String(error),
                    ...(typeof error?.code === "string" ? { code: error.code } : {})
                };
            }
        });
    }

    return Object.freeze({ isBusy: () => active });
}

module.exports = { registerSkillIpc };