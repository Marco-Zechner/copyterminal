const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const { fingerprintToolBundle, FINGERPRINT_VERSION } = require("./tool-fingerprint");
const { readVerifiedFile, verifyDirectory } = require("./file-reader");

const SOURCE_CHANGED = "TOOL_SOURCE_CHANGED";

function sourceChanged(message, cause) {
    const error = new Error(message, { cause });

    error.code = SOURCE_CHANGED;

    return error;
}

function validateApproval(approval) {
    if (!approval || approval.state !== "enabled"
        || approval.fingerprintVersion !== FINGERPRINT_VERSION
        || typeof approval.fingerprint !== "string"
        || !/^[0-9a-f]{64}$/.test(approval.fingerprint)
        || typeof approval.directory !== "string"
        || !path.isAbsolute(approval.directory)
        || approval.directory.includes("\0")) {
        throw new Error("Execution staging requires an approved bundle identity.");
    }
}

function matchesApproval(bundle, approval) {
    return bundle.version === approval.fingerprintVersion
        && bundle.fingerprint === approval.fingerprint;
}

// Create an isolated execution copy of the exact approved contents.
// This is ordinary filesystem isolation, not a sandbox against code
// or other processes already running with the same user permissions.
//
// Only the application's internal execution service may supply approval.
async function stageApprovedToolBundle(approval, {
    signal, checkpoint, temporaryParent = os.tmpdir()
} = {}) {
    validateApproval(approval);

    function check() {
        signal?.throwIfAborted();
        checkpoint?.();
        signal?.throwIfAborted();
    }

    check();

    let source;

    try {
        source = await fingerprintToolBundle(approval.directory, { signal, checkpoint });
    } catch (error) {
        check();

        throw sourceChanged("Approved tool source could not be verified for execution.", error);
    }

    check();

    if (source.directory !== approval.directory || !matchesApproval(source, approval)) {
        throw sourceChanged("Approved tool source fingerprint changed before execution staging.");
    }

    const parent = await fs.realpath(temporaryParent);

    await verifyDirectory(parent);

    const directory = await fs.mkdtemp(path.join(parent, "copyterminal-tool-execution-"));

    let released = false;
    let releasing = null;

    async function release() {
        if (released) return;
        if (releasing) return releasing;

        const operation = fs.rm(directory, {
            recursive: true, force: true, maxRetries: 5, retryDelay: 100
        }).then(() => {
            released = true;
        });

        releasing = operation;

        try {
            await operation;
        } finally {
            if (releasing === operation) releasing = null;
        }
    }

    try {
        check();

        // The fingerprint inventory is sorted and contains all parent
        // directories before their descendants. It excludes aliases,
        // unsupported paths and special filesystem objects.
        for (const entry of source.entries) {
            check();

            const relative = entry.path.split("/");
            const destination = path.join(directory, ...relative);

            if (entry.type === "directory") {
                await fs.mkdir(destination, { mode: 0o700 });
                continue;
            }

            const original = path.join(source.directory, ...relative);
            let bytes;

            try {
                bytes = await readVerifiedFile(
                    path.dirname(original), path.basename(original),
                    entry.size, { allowEmpty: true }
                );
            } catch (error) {
                check();

                throw sourceChanged(`Approved source file became unavailable: ${entry.path}`, error);
            }

            check();

            const digest = createHash("sha256").update(bytes).digest("hex");

            if (bytes.length !== entry.size || digest !== entry.sha256) {
                throw sourceChanged(`Approved source file changed during staging: ${entry.path}`);
            }

            const mode = 0o600 | entry.executableMode;

            await fs.writeFile(destination, bytes, { flag: "wx", mode });

            if (process.platform !== "win32") {
                await fs.chmod(destination, mode);
            }
        }

        check();

        const staged = await fingerprintToolBundle(directory, { signal, checkpoint });

        check();

        if (!matchesApproval(staged, approval)) {
            throw new Error("Staged execution bundle does not match the approved fingerprint.");
        }

        return Object.freeze({
            directory: staged.directory,
            fingerprint: staged.fingerprint,
            release
        });
    } catch (error) {
        try {
            await release();
        } catch (cleanupError) {
            throw new AggregateError(
                [error, cleanupError],
                `${error.message}; execution staging cleanup failed: ${cleanupError.message}`
            );
        }

        throw error;
    }
}

module.exports = {
    SOURCE_CHANGED,
    stageApprovedToolBundle
};