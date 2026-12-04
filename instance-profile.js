const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");

const DIRECTORY_NAME = process.platform === "linux"
    ? `copyterminal-profiles-v1-${process.geteuid()}`
    : "copyterminal-profiles-v1";
const PROFILE_PATTERN = /^instance-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function getOwnerPid(name) {
    if (typeof name !== "string") return null;

    const match = PROFILE_PATTERN.exec(name);

    if (!match) return null;

    const pid = Number(match[1]);

    return Number.isSafeInteger(pid) && pid > 0 && pid <= 2147483647
        ? pid : null;
}

function isDefinitelyDead(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) {
        return false;
    }

    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        // Access denied and other ambiguous failures do not prove
        // that the owning process has exited.
        return error.code === "ESRCH";
    }
}

function validatePrivateDirectory(stat) {
    if (process.platform !== "linux") return;

    if (stat.uid !== process.geteuid()) {
        throw new Error("Managed instance profile directory is not owned by the current user.");
    }

    if ((stat.mode & 0o077) !== 0) {
        throw new Error("Managed instance profile directory must not grant group or other access.");
    }
}

function validateManagedRoot(root) {
    if (typeof root !== "string" || !path.isAbsolute(root)
        || path.basename(root) !== DIRECTORY_NAME) {
        throw new Error("Invalid managed instance profile directory.");
    }

    const stat = fs.lstatSync(root);

    if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error("Managed instance profile directory must not be a symbolic link.");
    }

    validatePrivateDirectory(stat);
}

function createInstanceProfile(tempDirectory) {
    const canonicalTemp = fs.realpathSync.native(tempDirectory);
    const root = path.join(canonicalTemp, DIRECTORY_NAME);

    try {
        fs.mkdirSync(root, { mode: 0o700 });
    } catch (error) {
        if (error.code !== "EEXIST") throw error;
    }

    validateManagedRoot(root);

    const name = `instance-${process.pid}-${randomUUID()}`;
    const directory = path.join(root, name);

    // Publish the unique owner identity atomically with creation.
    // Other instances never need to inspect a partially written marker.
    fs.mkdirSync(directory, { mode: 0o700 });

    return Object.freeze({ root, name, directory });
}

function inspectCandidate(root, name) {
    const pid = getOwnerPid(name);

    if (pid === null) return { status: "unrecognized" };

    const directory = path.join(root, name);

    try {
        validateManagedRoot(root);

        const stat = fs.lstatSync(directory);

        if (!stat.isDirectory() || stat.isSymbolicLink()) {
            return { status: "unrecognized" };
        }

        validatePrivateDirectory(stat);

        return { status: "candidate", pid, directory };
    } catch (error) {
        if (error.code === "ENOENT") return { status: "missing" };

        return { status: "deferred", error: error.message };
    }
}

async function removeAbandonedProfile(root, name, { settleMs = 750 } = {}) {
    let candidate = inspectCandidate(root, name);

    if (candidate.status !== "candidate") return candidate;

    if (!isDefinitelyDead(candidate.pid)) {
        return { status: "active" };
    }

    // Chromium subprocesses can still be releasing inherited handles
    // after their main process has exited.
    if (settleMs > 0) await sleep(settleMs);

    candidate = inspectCandidate(root, name);

    if (candidate.status !== "candidate") return candidate;

    // Check ownership again after the settling delay.
    // A reused PID is treated conservatively as an active owner.
    if (!isDefinitelyDead(candidate.pid)) {
        return { status: "active" };
    }

    try {
        await fs.promises.rm(candidate.directory, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 250
        });

        return { status: "removed" };
    } catch (error) {
        // Retain the uniquely named profile for a future startup sweep.
        return { status: "deferred", error: error.message };
    }
}

async function sweepAbandonedProfiles(root, options = {}) {
    validateManagedRoot(root);

    const names = await fs.promises.readdir(root);
    const results = [];

    for (const name of names) {
        if (getOwnerPid(name) === null) continue;

        const result = await removeAbandonedProfile(root, name, options);

        results.push({ name, ...result });
    }

    return results;
}

async function waitAndCleanup(root, name, { attempts = 120, pollMs = 250, settleMs = 750 } = {}) {
    const candidate = inspectCandidate(root, name);

    if (candidate.status !== "candidate") return candidate;

    for (let attempt = 0; attempt < attempts; attempt++) {
        if (isDefinitelyDead(candidate.pid)) {
            return removeAbandonedProfile(root, name, { settleMs });
        }

        await sleep(pollMs);
    }

    // The helper must never wait indefinitely or force deletion.
    return { status: "active" };
}

function launchProfileCleanup(profile, {
    executable = process.execPath,
    onError = () => {}
} = {}) {
    const candidate = inspectCandidate(profile.root, profile.name);

    if (candidate.status !== "candidate" || candidate.pid !== process.pid
        || candidate.directory !== profile.directory) {
        throw new Error("Cannot launch cleanup for an unowned instance profile.");
    }

    const child = spawn(executable, [
        __filename, "--cleanup-profile", profile.root, profile.name
    ], {
        detached: true,
        windowsHide: true,
        stdio: "ignore",
        env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1"
        }
    });

    child.once("error", onError);
    child.unref();

    return child;
}

if (require.main === module) {
    const [command, root, name] = process.argv.slice(2);

    if (command !== "--cleanup-profile" || !root || !name) {
        process.exitCode = 1;
    } else {
        waitAndCleanup(root, name).then(result => {
            if (result.status === "deferred") process.exitCode = 1;
        }, error => {
            console.error(error.message);
            process.exitCode = 1;
        });
    }
}

module.exports = {
    DIRECTORY_NAME,
    getOwnerPid,
    isDefinitelyDead,
    createInstanceProfile,
    removeAbandonedProfile,
    sweepAbandonedProfiles,
    waitAndCleanup,
    launchProfileCleanup
};