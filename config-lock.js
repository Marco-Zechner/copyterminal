const fs = require("node:fs");
const path = require("node:path");

function withConfigLock(file, action) {
    const lockPath = `${path.resolve(file)}.lock`;
    let descriptor;

    try {
        descriptor = fs.openSync(lockPath, "wx");
    } catch (error) {
        if (error.code === "EEXIST") {
            throw new Error(`Configuration is locked: ${file}. Another instance may be saving it. Retry after it finishes.`);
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