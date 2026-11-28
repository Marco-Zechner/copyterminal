const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const OWNER_PATTERN = /^owner-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;

function busyError(file, cause, detail = "Another instance may be saving it. Retry after it finishes.") {
    const error = new Error(`Configuration is locked: ${file}. ${detail}`, { cause });
    error.code = "CONFIG_LOCK_BUSY";

    return error;
}

function isContention(error) {
    return ["EEXIST", "ENOENT", "ENOTDIR", "ENOTEMPTY"].includes(error.code)
        || (process.platform === "win32" && ["EPERM", "EBUSY"].includes(error.code));
}

function isDefinitelyDead(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) return false;

    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        return error.code === "ESRCH";
    }
}

function removeEmptyDirectory(lockPath) {
    try {
        fs.rmdirSync(lockPath);
    } catch {
        // Never recursively remove a lock directory.
        // Another contender may already have created its own marker.
        // An empty directory left behind is harmless and reusable.
    }
}

function inspectOwners(file, lockPath) {
    const info = fs.lstatSync(lockPath);

    if (!info.isDirectory() || info.isSymbolicLink()) {
        throw busyError(file, undefined,
            `Existing lock uses an unknown or legacy format (${lockPath}). Inspect it before manual removal.`);
    }

    const entries = fs.readdirSync(lockPath);

    for (const entry of entries) {
        const match = OWNER_PATTERN.exec(entry);

        if (!match) {
            throw busyError(file, undefined,
                `Unrecognized lock entry: ${entry}. Inspect it before manual removal.`);
        }

        const pid = Number(match[1]);

        if (!isDefinitelyDead(pid)) {
            throw busyError(file);
        }

        // Owner names are unique and never reused.
        // Concurrent recovery attempts may remove the same dead marker,
        // but cannot remove a new owner's differently named marker.
        fs.rmSync(path.join(lockPath, entry), { force: true });
    }
}

function acquireConfigLock(file) {
    const lockPath = `${path.resolve(file)}.lock`;
    const ownerName = `owner-${process.pid}-${randomUUID()}.lock`;
    const ownerPath = path.join(lockPath, ownerName);

    let createdOwner = false;
    let descriptor;

    try {
        try {
            fs.mkdirSync(lockPath);
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }

        inspectOwners(file, lockPath);

        descriptor = fs.openSync(ownerPath, "wx");
        createdOwner = true;

        try {
            fs.writeFileSync(descriptor, JSON.stringify({
                pid: process.pid,
                createdAt: new Date().toISOString()
            }) + "\n");
        } finally {
            fs.closeSync(descriptor);
            descriptor = undefined;
        }

        // Multiple contenders can encounter an empty directory.
        // Only proceed if this marker is the sole published owner.
        const owners = fs.readdirSync(lockPath);

        if (owners.length !== 1 || owners[0] !== ownerName) {
            throw busyError(file);
        }
    } catch (error) {
        if (createdOwner) {
            fs.rmSync(ownerPath, { force: true });
        }

        removeEmptyDirectory(lockPath);

        if (error.code === "CONFIG_LOCK_BUSY") throw error;
        if (isContention(error)) throw busyError(file, error);

        throw error;
    }

    let released = false;

    return function release() {
        if (released) return;

        fs.rmSync(ownerPath, { force: true });
        released = true;

        removeEmptyDirectory(lockPath);
    };
}

function withConfigLock(file, action) {
    const release = acquireConfigLock(file);

    try {
        return action();
    } finally {
        release();
    }
}

module.exports = { acquireConfigLock, withConfigLock };