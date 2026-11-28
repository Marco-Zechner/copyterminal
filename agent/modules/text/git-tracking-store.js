const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { withConfigLock } = require("../../../config-lock");

function repositoryKey(root) {
    const normalized = path.resolve(root);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function initialState(head) {
    return { head, cycles: 0, readCycles: 0 };
}

function validState(state) {
    return state && (state.head === null || typeof state.head === "string")
        && Number.isSafeInteger(state.cycles) && state.cycles >= 0
        && Number.isSafeInteger(state.readCycles) && state.readCycles >= 0
        && state.readCycles <= state.cycles;
}

function createTrackingStore(directory) {
    directory = path.resolve(directory);

    function getFile(root) {
        const hash = createHash("sha256").update(repositoryKey(root)).digest("hex");
        return path.join(directory, `${hash}.json`);
    }

    function read(file) {
        let contents;

        try {
            contents = fs.readFileSync(file, "utf8");
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        const document = JSON.parse(contents);

        if (document?.version !== 1 || !validState(document.state)) {
            throw new Error(`Invalid Git tracking data: ${file}`);
        }

        return document.state;
    }

    function write(file, state) {
        const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;

        try {
            fs.writeFileSync(temporary, JSON.stringify({ version: 1, state }, null, 2) + "\n", {
                encoding: "utf8", flag: "wx"
            });

            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    async function update(repository, transform = state => state) {
        fs.mkdirSync(directory, { recursive: true });

        const file = getFile(repository.root);
        const deadline = Date.now() + 2000;

        while (true) {
            try {
                return withConfigLock(file, () => {
                    const previous = read(file);

                    const current = previous?.head === repository.head
                        ? { ...previous }
                        : initialState(repository.head);

                    const next = transform(current);

                    if (!validState(next) || next.head !== repository.head) {
                        throw new Error("Invalid Git tracking state update.");
                    }

                    if (!previous || previous.head !== next.head
                        || previous.cycles !== next.cycles || previous.readCycles !== next.readCycles) {
                        write(file, next);
                    }

                    return { ...next };
                });
            } catch (error) {
                if (!error.message.startsWith("Configuration is locked:") || Date.now() >= deadline) {
                    throw error;
                }

                await delay(25);
            }
        }
    }

    return Object.freeze({ update });
}

module.exports = { createTrackingStore };