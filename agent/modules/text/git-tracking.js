const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execute = promisify(execFile);
const { createTrackingStore } = require("./git-tracking-store");
const repositoryRuns = new Map();
const pendingObservations = new Map();

let persistentStore = null;

function configureTrackingStore(directory) {
    persistentStore = createTrackingStore(directory);
}
const READ_ONLY_TOOLS = new Set([
    "read", "tree", "search", "rg", "help", "verify-root", "switch-root", "allowed-roots", "copy-file"
]);

async function runGit(cwd, args) {
    const { stdout } = await execute("git", args, {
        cwd, encoding: "utf8", windowsHide: true, timeout: 5000,
        maxBuffer: 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", LANGUAGE: "C" }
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

async function readRepositoryRoot(cwd) {
    const selected = path.resolve(typeof cwd === "string" && cwd.trim() ? cwd.trim() : os.homedir());

    try {
        return await runGit(selected, ["rev-parse", "--show-toplevel"]);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        if (/not a git repository/i.test(String(error.stderr ?? error.message))) return null;
        throw error;
    }
}

async function readRepository(root) {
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
        const seconds = Number(await runGit(root, ["show", "-s", "--format=%ct", head]));

        if (!Number.isSafeInteger(seconds)) throw new Error("Invalid Git commit timestamp.");

        committedAt = seconds * 1000;

        if (!Number.isSafeInteger(committedAt)) {
            throw new Error("Git commit timestamp exceeds safe integer bounds.");
        }
    }

    return { root, branch: branch || "detached HEAD", head, committedAt };
}

async function updateRunState(cwd, transform = state => state) {
    const root = await readRepositoryRoot(cwd);

    return root ? updateRepositoryState(root, transform) : null;
}

function repositoryKey(root) {
    const normalized = path.resolve(root);

    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function updateRepositoryState(root, transform = state => state) {
    if (persistentStore) {
        const { repository, state } = await persistentStore.updateObserved(root, () => readRepository(root), transform);

        return createSnapshot(repository, state);
    }

    const key = repositoryKey(root);
    const previousObservation = pendingObservations.get(key) ?? Promise.resolve();

    const observation = previousObservation.catch(() => {}).then(async () => {
        const repository = await readRepository(root);
        const previous = repositoryRuns.get(key);

        const current = previous?.head === repository.head
            ? { ...previous }
            : { head: repository.head, cycles: 0, readCycles: 0 };

        const next = transform(current);
        repositoryRuns.set(key, next);

        return createSnapshot(repository, next);
    });

    pendingObservations.set(key, observation);

    try {
        return await observation;
    } finally {
        if (pendingObservations.get(key) === observation) {
            pendingObservations.delete(key);
        }
    }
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

function incrementRun(current, { mode = "agent", readOnly = false } = {}) {
    current.cycles++;

    if (mode === "agent" && readOnly) {
        current.readCycles++;
    } else {
        current.readCycles = 0;
    }

    return current;
}

async function recordRunStart(cwd, options = {}) {
    return updateRunState(cwd, current => incrementRun(current, options));
}

async function getTracking(cwd) {
    return updateRunState(cwd);
}

function isReadOnlyAgentRun(modules) {
    if (!Array.isArray(modules)) return false;

    const tools = modules.filter(module =>
        module && module.type !== "text" && module.type !== "section"
    );

    if (!tools.length) return false;

    return tools.every(module => {
        if (module.dynamicTool === true) return false;
        if (READ_ONLY_TOOLS.has(module.type)) return true;
        if (module.type === "extensions") {
            try {
                const { normalizeArguments } = require("../../../extensions/management-arguments");
                const { action } = normalizeArguments(module.args === undefined ? {} : module.args);
                return ["list", "validate-tool", "list-skills", "search-skills", "get-skill"].includes(action);
            } catch {
                return false;
            }
        }
        if (module.type !== "git") return false;

        const command = String(module.value ?? "").trim();

        if (/[\r\n;&|`$(){}<>]/.test(command)) return false;

        return /^(?:status|diff)(?:\s+(?:"[^"]*"|'[^']*'|[^\s]+))*$/i.test(command);
    });
}

function createRunTracker(cwd, options = {}) {
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = resolve; });

    const repositories = new Map();
    const failures = [];

    let started = false;
    let cancelled = false;
    let switched = false;
    let finalRoot = cwd;
    let pending = Promise.resolve();
    let snapshotPromise = null;

    function enqueue(directory) {
        pending = pending.then(async () => {
            const repository = await readRepositoryRoot(directory);

            if (!repository) return;

            const key = repositoryKey(repository);

            if (repositories.has(key)) return;

            // Register before updating so an ambiguous persistence failure
            // cannot cause a second increment on revisiting this repository.
            repositories.set(key, repository);

            await updateRepositoryState(repository,
                current => incrementRun(current, options));
        }).catch(error => {
            failures.push({ directory, error });
        });

        return pending;
    }

    async function waitForVisits() {
        await ready;

        if (!cancelled) await pending;
    }

    function visit(directory) {
        if (!started || cancelled) {
            throw new Error("Cannot track a root transition before execution starts.");
        }

        if (typeof directory !== "string" || !path.isAbsolute(directory)) {
            throw new Error("Invalid tracked execution root.");
        }

        switched = true;
        finalRoot = directory;

        return enqueue(directory);
    }

    async function collect() {
        await waitForVisits();

        if (cancelled) return null;

        // Preserve the original single-repository result shape and footer.
        if (!switched) {
            if (failures.length) throw failures[0].error;

            return getTracking(cwd);
        }

        const snapshots = [];

        try {
            const repository = await readRepositoryRoot(finalRoot);

            if (repository && !repositories.has(repositoryKey(repository))) {
                // A repository created during execution can be observed,
                // but must not receive a retroactive run-start increment.
                repositories.set(repositoryKey(repository), repository);
            }
        } catch (error) {
            failures.push({ directory: finalRoot, error });
        }

        for (const repository of repositories.values()) {
            try {
                snapshots.push(await updateRepositoryState(repository));
            } catch (error) {
                failures.push({ directory: repository, error });
            }
        }

        const errors = failures.map(({ directory, error }) => ({
            directory,
            error: error.message ?? String(error)
        }));

        const lines = [
            `Initial root: ${cwd}`,
            `Final root: ${finalRoot}`,
            `Git repositories observed: ${snapshots.length}`
        ];

        for (const snapshot of snapshots) {
            lines.push("", `Repository: ${snapshot.root}`, snapshot.summary);
        }

        for (const failure of errors) {
            lines.push("", `Git tracking unavailable (${failure.directory}): ${failure.error}`);
        }

        return {
            kind: "repositories",
            initialRoot: cwd,
            finalRoot,
            repositories: snapshots,
            errors,
            summary: lines.join("\r\n")
        };
    }

    return {
        start() {
            if (started || cancelled) return;

            started = true;
            enqueue(cwd);
            resolveReady();
        },

        cancel() {
            if (started || cancelled) return;

            cancelled = true;
            resolveReady();
        },

        visit,
        waitForVisits,

        get() {
            if (!snapshotPromise) snapshotPromise = collect();

            return snapshotPromise;
        }
    };
}

module.exports = { recordRunStart, getTracking, isReadOnlyAgentRun, createRunTracker, configureTrackingStore };