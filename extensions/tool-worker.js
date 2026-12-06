const path = require("node:path");
const { failure, validateToolResult } = require("../agent/tools/tool-result");

const REQUEST_FIELDS = Object.freeze(["entrypoint", "args", "payload"]);
const RESULT_FIELDS = Object.freeze(["ok", "output", "error", "exitCode"]);

function isRecord(value) {
    return value !== null && typeof value === "object"
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function validateRequest(request) {
    if (!isRecord(request) || Object.keys(request).length !== REQUEST_FIELDS.length
        || REQUEST_FIELDS.some(key => !Object.hasOwn(request, key))) {
        throw new Error("Invalid dynamic tool worker request.");
    }

    if (typeof request.entrypoint !== "string" || !path.isAbsolute(request.entrypoint)
        || request.entrypoint.includes("\0")) {
        throw new Error("Dynamic tool worker requires an absolute entrypoint.");
    }

    if (!isRecord(request.args)) {
        throw new Error("Dynamic tool worker requires normalized arguments.");
    }

    for (const [name, value] of Object.entries(request.args)) {
        if (["__proto__", "prototype", "constructor"].includes(name)) {
            throw new Error(`Invalid dynamic tool argument name: ${name}`);
        }

        if (!(typeof value === "string" && !value.includes("\0"))
            && typeof value !== "boolean" && !Number.isSafeInteger(value)) {
            throw new Error(`Invalid normalized argument: ${name}`);
        }
    }

    if (request.payload !== null && typeof request.payload !== "string") {
        throw new Error("Invalid dynamic tool payload.");
    }
}

function normalizeResult(result) {
    if (!isRecord(result)) {
        throw new Error("Dynamic tool must return a result object.");
    }

    for (const key of Object.keys(result)) {
        if (!RESULT_FIELDS.includes(key)) {
            throw new Error(`Unsupported dynamic tool result field: ${key}`);
        }
    }

    validateToolResult(result);

    const normalized = { ok: result.ok };

    for (const key of ["output", "error", "exitCode"]) {
        if (Object.hasOwn(result, key) && result[key] !== undefined) {
            normalized[key] = result[key];
        }
    }

    return normalized;
}

async function execute(request) {
    try {
        validateRequest(request);

        const implementation = require(request.entrypoint);

        if (typeof implementation !== "function") {
            throw new Error("Dynamic tool entrypoint must export a function.");
        }

        const result = await implementation(Object.freeze({
            args: Object.freeze({ ...request.args }),
            payload: request.payload,
            cwd: process.cwd()
        }));

        return normalizeResult(result);
    } catch (error) {
        return failure(error);
    }
}

function start() {
    if (typeof process.send !== "function" || !process.connected) {
        console.error("Dynamic tool worker requires a parent IPC channel.");
        process.exitCode = 1;
        return;
    }

    process.once("message", async request => {
        const result = await execute(request);

        process.send({ type: "result", result }, error => {
            if (error) {
                console.error(`Unable to deliver dynamic tool result: ${error.message}`);
                process.exitCode = 1;
            }

            if (process.connected) process.disconnect();
        });
    });
}

if (require.main === module) start();

module.exports = { normalizeResult };