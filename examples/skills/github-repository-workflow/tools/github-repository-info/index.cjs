const { spawnSync } = require("node:child_process");
const path = require("node:path");

function runGit(cwd, args) {
    const result = spawnSync("git", ["--no-pager", ...args], {
        cwd, encoding: "utf8", windowsHide: true,
        timeout: 5000, maxBuffer: 64 * 1024,
        env: {
            ...process.env,
            GIT_OPTIONAL_LOCKS: "0",
            GIT_TERMINAL_PROMPT: "0"
        }
    });

    if (result.error || result.signal || !Number.isInteger(result.status)) {
        throw new Error("Git is unavailable or a local Git query exceeded its execution limits.");
    }

    return { status: result.status, output: result.stdout.trim() };
}

function githubRepository(remote) {
    let repositoryPath;

    const scp = /^git@github\.com:([^?#\s]+)$/i.exec(remote);

    if (scp) {
        repositoryPath = scp[1];
    } else {
        let url;

        try {
            url = new URL(remote);
        } catch {
            return null;
        }

        if (url.hostname !== "github.com" || url.port || url.search || url.hash) return null;

        if (url.protocol !== "https:" && !(url.protocol === "ssh:" && url.username === "git")) {
            return null;
        }

        repositoryPath = url.pathname.replace(/^\//, "");
    }

    const match = /^([a-zA-Z0-9-]+)\/([a-zA-Z0-9_.-]+)$/.exec(repositoryPath);

    if (!match) return null;

    const owner = match[1];
    const repository = match[2].replace(/\.git$/i, "");

    if (!repository || repository === "." || repository === "..") return null;

    return `${owner}/${repository}`;
}

module.exports = ({ cwd }) => {
    try {
        if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
            return { ok: false, error: "An absolute project directory is required." };
        }

        const workTree = runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);

        if (workTree.status !== 0 || workTree.output !== "true") {
            return { ok: false, error: "The current project directory is not inside a Git working tree." };
        }

        const branch = runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);

        if (![0, 1].includes(branch.status)) {
            return { ok: false, error: "Unable to determine the current Git branch." };
        }

        if (branch.status === 0 && !branch.output) {
            return { ok: false, error: "Git returned an empty branch name." };
        }

        const head = runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);

        if (![0, 1].includes(head.status) || (head.status === 1 && branch.status !== 0)) {
            return { ok: false, error: "Unable to determine the current Git commit." };
        }

        if (head.status === 0 && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head.output)) {
            return { ok: false, error: "Git returned an unexpected commit identity." };
        }

        const origin = runGit(cwd, ["config", "--local", "--get", "remote.origin.url"]);

        if (![0, 1].includes(origin.status)) {
            return { ok: false, error: "Unable to inspect the local origin configuration." };
        }

        const repository = origin.status === 0 ? githubRepository(origin.output) : null;

        // Never return the raw remote URL or Git stderr. Either may
        // contain credentials, private paths or unrelated configuration.
        const result = {
            branch: branch.status === 0 ? branch.output : null,
            detached: branch.status === 1,
            commit: head.status === 0 ? head.output : null,
            origin: {
                kind: origin.status === 1 ? "missing" : repository ? "github" : "other",
                repository
            }
        };

        return { ok: true, output: JSON.stringify(result, null, 2) + "\n" };
    } catch (error) {
        return {
            ok: false,
            error: error.message === "Git is unavailable or a local Git query exceeded its execution limits."
                ? error.message
                : "Unable to inspect the local Git repository."
        };
    }
};