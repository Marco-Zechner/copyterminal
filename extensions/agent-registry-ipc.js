// Main-process boundary for the live Agent registry. Renderer requests
// may supply source and an opaque preparation ID, but never executable
// services, definitions or authorization records.
function registerAgentRegistryIpc(ipcMain, { live, authorizeSender, assertCanPrepare }) {
    if (!live || !["parse", "diagnose", "prepare", "consume"].every(name =>
        typeof live[name] === "function")
        || typeof authorizeSender !== "function" || typeof assertCanPrepare !== "function") {
        throw new Error("Agent registry IPC requires application-owned preparation services.");
    }

    function getOwner(event) {
        const owner = authorizeSender(event);

        if (!owner?.frame || typeof owner.frame !== "object") {
            throw new Error("Agent registry access requires an authorized main frame.");
        }

        return owner.frame;
    }

    function failure(error) {
        return {
            ok: false,
            error: error?.message || String(error),
            ...(error?.code ? { code: error.code } : {})
        };
    }

    const handlers = {
        "agent:parse": async (event, source) => {
            const owner = getOwner(event);
            const result = await live.parse(source);

            if (getOwner(event) !== owner) throw new Error("Requesting frame changed during parsing.");

            return result;
        },
        "diagnostics:agent": async (event, source) => {
            const owner = getOwner(event);
            const result = await live.diagnose(source);

            if (getOwner(event) !== owner) throw new Error("Requesting frame changed during validation.");

            return result;
        },
        "agent:prepare": async (event, source) => {
            const owner = getOwner(event);

            assertCanPrepare();

            const result = await live.prepare(owner, source);

            assertCanPrepare();

            if (getOwner(event) !== owner) {
                throw new Error("Requesting frame changed during Agent preparation.");
            }

            return result;
        }
    };

    for (const [channel, handler] of Object.entries(handlers)) {
        ipcMain.handle(channel, async (event, source) => {
            try {
                return await handler(event, source);
            } catch (error) {
                return failure(error);
            }
        });
    }

    // Deliberately not an IPC endpoint. Only the application's actual
    // Run handler can consume an execution preparation.
    function consume(event, request) {
        if (request?.mode !== "agent") {
            throw new Error("Expected an Agent execution request.");
        }

        const owner = getOwner(event);

        assertCanPrepare();

        return live.consume(owner, {
            preparationId: request.preparationId,
            source: request.input
        });
    }

    return Object.freeze({ consume });
}

module.exports = { registerAgentRegistryIpc };