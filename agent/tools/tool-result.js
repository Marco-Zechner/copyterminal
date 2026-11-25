function attachOutput(result, output, { prefix = "", suffix = "" } = {}) {
    if (typeof prefix !== "string" || typeof suffix !== "string") {
        throw new Error("Structural output must be text.");
    }

    if (prefix || suffix) {
        if (output !== undefined && typeof output !== "string") {
            throw new Error("Tool output must be text.");
        }

        result.output = prefix + (output ?? "") + suffix;

        if (prefix) result.structuralPrefixChars = prefix.length;
        if (suffix) result.structuralSuffixChars = suffix.length;
    } else if (output !== undefined) {
        result.output = output;
    }

    return result;
}

function success(output, exitCode, layout) {
    const result = { ok: true };

    if (exitCode !== undefined && exitCode !== null) result.exitCode = exitCode;

    return attachOutput(result, output, layout);
}

function failure(error, output, exitCode, layout) {
    const result = {
        ok: false,
        error: String(error?.message || error || "Tool failed.")
    };

    if (exitCode !== undefined && exitCode !== null) result.exitCode = exitCode;

    return attachOutput(result, output, layout);
}

function validateToolResult(result) {
    if (!result || typeof result !== "object" || Array.isArray(result) || typeof result.ok !== "boolean") {
        throw new Error("Invalid tool result: expected an object with a boolean ok property.");
    }

    if (result.output !== undefined && typeof result.output !== "string") {
        throw new Error("Invalid tool result: output must be a string.");
    }

    for (const key of ["structuralPrefixChars", "structuralSuffixChars"]) {
        if (result[key] !== undefined &&
            (!Number.isSafeInteger(result[key]) || result[key] < 0)) {
            throw new Error(`Invalid tool result: ${key} must be a non-negative safe integer.`);
        }
    }

    const prefixChars = result.structuralPrefixChars ?? 0;
    const suffixChars = result.structuralSuffixChars ?? 0;

    if (prefixChars + suffixChars > (result.output?.length ?? 0)) {
        throw new Error("Invalid tool result: structural output exceeds output length.");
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