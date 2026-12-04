const { parentPort, workerData } = require("node:worker_threads");
const { inspectBashExec } = require("./bash-exec-inspection");

async function main() {
    try {
        await inspectBashExec(workerData.source);
        parentPort.postMessage({ ok: true });
    } catch (error) {
        parentPort.postMessage({
            ok: false,
            error: error instanceof Error ? error.message : String(error)
        });
    }
}

main();