function success(output, exitCode) {
    const result = { ok: true };

    if (output !== undefined) result.output = output;
    if (exitCode !== undefined && exitCode !== null) result.exitCode = exitCode;

    return result;
}

function failure(error, output, exitCode) {
    const result = {
        ok: false,
        error: String(error?.message || error || "Tool failed.")
    };

    if (output !== undefined) result.output = output;
    if (exitCode !== undefined && exitCode !== null) result.exitCode = exitCode;

    return result;
}

function validateToolResult(result) {
    if (!result || typeof result !== "object" || Array.isArray(result) || typeof result.ok !== "boolean") {
        throw new Error("Invalid tool result: expected an object with a boolean ok property.");
    }

    if (result.output !== undefined && typeof result.output !== "string") {
        throw new Error("Invalid tool result: output must be a string.");
    }

    if (result.exitCode !== undefined && !Number.isInteger(result.exitCode)) {
        throw new Error("Invalid tool result: exitCode must be an integer.");
    }

    if (!result.ok && (typeof result.error !== "string" || !result.error.trim())) {
        throw new Error("Invalid tool result: failed results require an error message.");
    }

    if (result.ok && result.error !== undefined) {
        throw new Error("Invalid tool result: successful results cannot contain an error.");
    }

    if (result.ok && result.exitCode !== undefined && result.exitCode !== 0) {
        throw new Error("Invalid tool result: a nonzero exit code cannot indicate success.");
    }

    return result;
}

module.exports = { success, failure, validateToolResult };