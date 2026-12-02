const { success, failure } = require("../tools/tool-result");

const { TARGET } = require("./parser");
const { createSnapshot, verifyDocumentHash } = require("./document");

function assertArguments(args, allowed, requiresTarget = true) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new TypeError("Tool arguments must be an object.");
    }

    for (const key of Object.keys(args)) {
        if (!allowed.includes(key)) {
            throw new Error(`Unsupported argument: ${key}`);
        }
    }

    if (requiresTarget && args.path !== TARGET) {
        throw new Error(`Hotfix requires path="${TARGET}". Filesystem paths are forbidden.`);
    }
}

function checkpointFor(context = {}) {
    return () => {
        context.checkpoint?.();
        context.signal?.throwIfAborted();
    };
}

function integerArgument(value, name, fallback, minimum = 0) {
    if (value === undefined) return fallback;

    if (typeof value !== "number" &&
        (typeof value !== "string" || !/^\d+$/.test(value))) {
        throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
    }

    const number = Number(value);

    if (!Number.isSafeInteger(number) || number < minimum) {
        throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
    }

    return number;
}

function toolFailure(name, error) {
    return failure(error, undefined, undefined, {
        prefix: `[Hotfix ${name} error] ${error.message ?? String(error)}\r\n`
    });
}

function proposedDocument(snapshot, source, checkpoint) {
    checkpoint();

    const next = createSnapshot(source, checkpoint);

    return {
        source: next.source,
        hash: next.hash,
        changed: next.source !== snapshot.source
    };
}

function editResult(output, proposal, layout) {
    return {
        ...success(output, undefined, layout),
        ...(proposal.changed ? { proposedSource: proposal.source } : {}),
        proposedHash: proposal.hash,
        changed: proposal.changed
    };
}

module.exports = {
    assertArguments, checkpointFor, integerArgument, toolFailure, proposedDocument, editResult, verifyDocumentHash
};