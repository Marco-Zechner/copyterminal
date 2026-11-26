const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execute = promisify(execFile);
const repositoryRuns = new Map();
const READ_ONLY_TOOLS = new Set(["read", "tree", "search", "help"]);

async function runGit(cwd, args) {
    const { stdout } = await execute("git", args, {
        cwd, encoding: "utf8", windowsHide: true, timeout: 5000,
        maxBuffer: 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }
    });

    return stdout.replace(/[\r\n]+$/, "");
}

function formatCommitAge(timestamp) {
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));

    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;

    return `${Math.floor(seconds / 86400)}d ago`;
}

async function readRepository(cwd) {
    const selected = path.resolve(typeof cwd === "string" && cwd.trim() ? cwd.trim() : os.homedir());

    let root;

    try {
        root = await runGit(selected, ["rev-parse", "--show-toplevel"]);
    } catch (error) {
        if (/not a git repository/i.test(String(error.stderr ?? error.message))) return null;
        throw error;
    }

    const branch = await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
        .catch(error => {
            if (error.code === 1) return "detached HEAD";
            throw error;
        });

    const head = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"])
        .catch(error => {
            if (error.code === 1) return null;
            throw error;
        });

    let committedAt = null;

    if (head !== null) {
        const seconds = Number(await runGit(root, ["show", "-s", "--format=%ct", "HEAD"]));

        if (!Number.isSafeInteger(seconds)) throw new Error("Invalid Git commit timestamp.");

        committedAt = seconds * 1000;

        if (!Number.isSafeInteger(committedAt)) {
            throw new Error("Git commit timestamp exceeds safe integer bounds.");
        }
    }

    return { root, branch: branch || "detached HEAD", head, committedAt };
}

function getRunState(repository) {
    const previous = repositoryRuns.get(repository.root);

    if (previous?.head === repository.head) return previous;

    const state = { head: repository.head, cycles: 0, readCycles: 0 };
    repositoryRuns.set(repository.root, state);

    return state;
}

function createSnapshot(repository, state) {
    const age = repository.committedAt === null
        ? "no commits"
        : formatCommitAge(repository.committedAt);

    return {
        kind: "repository",
        ...repository,
        cycles: state.cycles,
        readCycles: state.readCycles,
        summary: [
            `branch: ${repository.branch}`,
            `last commit: ${age}`,
            `total cycles since commit: ${state.cycles}`,
            `read cycles since last edit: ${state.readCycles}`
        ].join("\r\n")
    };
}

async function recordRunStart(cwd, { mode = "agent", readOnly = false } = {}) {
    const repository = await readRepository(cwd);
    if (!repository) return null;

    const state = getRunState(repository);

    state.cycles++;

    if (mode === "agent" && readOnly) {
        state.readCycles++;
    } else {
        state.readCycles = 0;
    }

    repositoryRuns.set(repository.root, state);

    return createSnapshot(repository, state);
}

async function getTracking(cwd) {
    const repository = await readRepository(cwd);
    if (!repository) return null;

    return createSnapshot(repository, getRunState(repository));
}

function isReadOnlyAgentRun(modules) {
    if (!Array.isArray(modules)) return false;

    const tools = modules.filter(module =>
        module && module.type !== "text" && module.type !== "section"
    );

    if (!tools.length) return false;

    return tools.every(module => {
        if (READ_ONLY_TOOLS.has(module.type)) return true;
        if (module.type !== "git") return false;

        const command = String(module.value ?? "").trim();

        if (/[\r\n;&|`$(){}<>]/.test(command)) return false;

        return /^(?:status|diff)(?:\s+(?:"[^"]*"|'[^']*'|[^\s]+))*$/i.test(command);
    });
}

function createRunTracker(cwd, options = {}) {
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = resolve; });

    let started = false;
    let cancelled = false;
    let startPromise = null;
    let snapshotPromise = null;

    return {
        start() {
            if (started || cancelled) return;

            started = true;
            startPromise = recordRunStart(cwd, options);
            resolveReady();
        },

        cancel() {
            if (started || cancelled) return;

            cancelled = true;
            resolveReady();
        },

        get() {
            if (!snapshotPromise) {
                snapshotPromise = ready.then(async () => {
                    if (cancelled) return null;

                    await startPromise;
                    return getTracking(cwd);
                });
            }

            return snapshotPromise;
        }
    };
}

module.exports = { recordRunStart, getTracking, isReadOnlyAgentRun, createRunTracker };