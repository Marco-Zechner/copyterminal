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

function timestamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, "0");
    const ms = String(d.getMilliseconds()).padStart(3, "0");

    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}`;
}

function toolCall(name, args = "") {
    return `${timestamp()} :${name}${args ? ` \`${args}\`` : ""}\r\n`;
}

function ensureNewline(value) {
    return /(?:\r\n|\r|\n)$/.test(value) ? value : value + "\r\n";
}

module.exports = { resolveFile, readLines, timestamp, toolCall, ensureNewline };
