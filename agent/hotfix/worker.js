const { parentPort, isMainThread } = require("node:worker_threads");
const { getTool } = require("./registry");
const { createSnapshot } = require("./document");

if (isMainThread || !parentPort) {
    throw new Error("Hotfix tool worker requires a dedicated worker thread.");
}

parentPort.on("message", request => {
    const id = request?.id;

    try {
        if (!Number.isSafeInteger(id) || id < 1) {
            throw new Error("Invalid Hotfix worker request identity.");
        }

        const tool = getTool(request.type);
        const snapshot = createSnapshot(request.source);

        if (snapshot.hash !== request.hash) {
            throw new Error("Hotfix worker input hash mismatch.");
        }

        const result = tool.run(request.args, snapshot, {
            validCodeBlock: request.validCodeBlock
        });

        parentPort.postMessage({ id, result });
    } catch (error) {
        parentPort.postMessage({
            id,
            error: error?.message || String(error)
        });
    }
});