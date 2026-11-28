const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { withConfigLock } = require("../../config-lock");
const { GLOBAL_IGNORE_FILE } = require("./directory-utils");

function createGlobalIgnoreConfig(file = GLOBAL_IGNORE_FILE) {
    file = path.resolve(file);

    function readExisting() {
        const stat = fs.lstatSync(file);

        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error("Global ignore configuration must be a regular file.");
        }

        const bytes = fs.readFileSync(file);

        return {
            text: bytes.toString("utf8"),
            revision: createHash("sha256").update(bytes).digest("hex")
        };
    }

    function load() {
        try {
            return readExisting();
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }

        try {
            fs.writeFileSync(file, "", { encoding: "utf8", flag: "wx" });
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }

        return readExisting();
    }

    function saveUnlocked(text, expectedRevision) {
        if (typeof text !== "string") {
            throw new Error("Global ignore rules must be text.");
        }

        if (typeof expectedRevision !== "string") {
            throw new Error("Missing global ignore configuration revision.");
        }

        const verifyRevision = () => {
            if (readExisting().revision !== expectedRevision) {
                throw new Error("Global ignore rules changed externally. Reload before saving.");
            }
        };

        verifyRevision();

        const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);

        try {
            fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx" });

            // Recheck immediately before replacing the existing configuration.
            verifyRevision();

            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }

        return readExisting();
    }

    function save(text, expectedRevision) {
        return withConfigLock(file, () => saveUnlocked(text, expectedRevision));
    }

    return { load, save };
}

module.exports = { createGlobalIgnoreConfig };