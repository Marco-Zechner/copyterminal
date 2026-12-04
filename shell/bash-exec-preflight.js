const path = require("node:path");
const { Worker } = require("node:worker_threads");

const MAX_SOURCE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;

function validateBashExec(source, { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (signal?.aborted) {
        return Promise.reject(new Error("exec was cancelled before Bash validation."));
    }

    if (typeof source !== "string") {
        return Promise.reject(new Error("Bash exec requires a command."));
    }

    // Match the source normalization performed by createBashRun.
    const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

    if (normalized.includes("\0")) {
        return Promise.reject(new Error("Bash exec commands cannot contain NUL characters."));
    }

    if (Buffer.byteLength(normalized, "utf8") > MAX_SOURCE_BYTES) {
        return Promise.reject(new Error("Bash exec validation is limited to 64 KiB. Use bash for larger scripts."));
    }

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return Promise.reject(new Error("Invalid Bash validation timeout."));
    }

    return new Promise((resolve, reject) => {
        const worker = new Worker(path.join(__dirname, "bash-exec-worker.js"), {
            workerData: { source: normalized },
            execArgv: []
        });

        let settled = false;
        let timer;

        function finish(error) {
            if (settled) return;

            settled = true;

            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);

            // Do not release the preflight lock until the worker has
            // settled, including cancellation and timeout paths.
            worker.terminate().then(
                () => error ? reject(error) : resolve(),
                terminationError => reject(new Error(
                    `${error ? `${error.message}; ` : ""}Bash validator cleanup failed: ${terminationError.message}`
                ))
            );
        }

        function abort() {
            finish(new Error("exec was cancelled during Bash validation."));
        }

        worker.once("message", result => {
            if (result?.ok === true) {
                finish();
            } else if (result?.ok === false && typeof result.error === "string") {
                finish(new Error(result.error));
            } else {
                finish(new Error("Invalid response from Bash validator."));
            }
        });

        worker.once("error", error => {
            finish(new Error(`Bash validator failed: ${error.message}`));
        });

        worker.once("exit", code => {
            if (!settled) {
                finish(new Error(`Bash validator exited without a result: ${code}`));
            }
        });

        timer = setTimeout(() => {
            finish(new Error("Bash exec validation timed out."));
        }, timeoutMs);

        signal?.addEventListener("abort", abort, { once: true });

        if (signal?.aborted) abort();
    });
}

module.exports = { MAX_SOURCE_BYTES, validateBashExec };