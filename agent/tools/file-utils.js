const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_CWD = "C:\\Users\\marco";

function resolveFile(filePath, cwd) {
    if (!filePath || typeof filePath !== "string") throw new Error("Missing path argument.");

    const root = path.resolve(cwd?.trim() || DEFAULT_CWD);
    const target = path.resolve(root, filePath);
    const relative = path.relative(root, target);

    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error("Path is outside the selected root folder.");
    }

    return target;
}

function readLines(file) {
    return fs.readFileSync(file, "utf8").split(/\r\n|\r|\n/);
}

module.exports = { resolveFile, readLines };
