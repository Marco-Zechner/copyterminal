const fs = require("node:fs");
const path = require("node:path");

function withConfigLock(file, action) {
    const lockPath = `${path.resolve(file)}.lock`;
    let descriptor;

    try {
        descriptor = fs.openSync(lockPath, "wx");
    } catch (error) {
        const contention = error.code === "EEXIST" ||
            (process.platform === "win32" && ["EPERM", "EBUSY"].includes(error.code));

        if (contention) {
            const busy = new Error(
                `Configuration is locked: ${file}. Another instance may be saving it. Retry after it finishes.`, { cause: error }
            );

            busy.code = "CONFIG_LOCK_BUSY";
            throw busy;
        }

        throw error;
    }

    try {
        fs.writeFileSync(descriptor, JSON.stringify({
            pid: process.pid,
            createdAt: new Date().toISOString()
        }) + "\n");

        return action();
    } finally {
        try {
            fs.closeSync(descriptor);
        } finally {
            fs.rmSync(lockPath, { force: true });
        }
    }
}

module.exports = { withConfigLock };