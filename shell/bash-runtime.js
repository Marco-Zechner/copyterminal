const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createBashEnvironment } = require("./bash");

const PROBE_TIMEOUT_MS = 8000;

const BASH_CANDIDATES = Object.freeze([
    "/usr/bin/bash",
    "/bin/bash"
]);

function inspectExecutable(candidate) {
    try {
        const canonical = fs.realpathSync.native(candidate);

        if (!fs.statSync(canonical).isFile()) return null;

        fs.accessSync(canonical, fs.constants.X_OK);

        return canonical;
    } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) {
            return null;
        }

        throw error;
    }
}

function probeExecutable(executable) {
    const result = spawnSync(executable, [
        "--noprofile", "--norc", "-c", 'printf "%s\\n" "$BASH_VERSION"'
    ], {
        cwd: path.dirname(executable),
        env: createBashEnvironment(),
        encoding: "utf8",
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
    });

    if (result.error) throw result.error;

    if (result.status !== 0) {
        throw new Error(`Bash version probe exited with ${result.status ?? result.signal ?? "unknown status"}.`);
    }

    return result.stdout.trim();
}

function parseBashVersion(output) {
    if (typeof output !== "string") {
        throw new Error("Invalid Bash version response.");
    }

    const version = output.trim();
    const match = /^(\d+)\.(\d+)\.(\d+)(?:\(\d+\))?(?:-[a-zA-Z0-9._-]+)?$/.exec(version);

    if (!match) {
        throw new Error(`Invalid Bash version response: ${version.slice(0, 200)}`);
    }

    const [major, minor, patch] = match.slice(1, 4).map(Number);

    if (![major, minor, patch].every(Number.isSafeInteger) || major < 1) {
        throw new Error("Invalid Bash version numbers.");
    }

    return { version, major, minor, patch };
}

function createBashRuntimeResolver({
    platform = process.platform,
    inspect = inspectExecutable,
    probe = probeExecutable
} = {}) {
    let cached = null;

    function resolve() {
        if (platform !== "linux") {
            throw new Error("Bash execution is only supported on Linux.");
        }

        if (cached) return cached;

        const observed = new Set();
        const failures = [];

        for (const candidate of BASH_CANDIDATES) {
            try {
                const executable = inspect(candidate);

                if (executable === null) continue;

                if (typeof executable !== "string" || !path.posix.isAbsolute(executable)) {
                    throw new Error("Bash runtime discovery returned a non-absolute executable path.");
                }

                if (observed.has(executable)) continue;
                observed.add(executable);

                const version = parseBashVersion(probe(executable));

                cached = Object.freeze({ executable, ...version });

                return cached;
            } catch (error) {
                failures.push(`${candidate}: ${error.message}`);
            }
        }

        const details = failures.length ? `\n${failures.join("\n")}` : "";

        throw new Error(
            "Bash could not be located or validated. " +
            "Install the native Linux Bash package and restart CopyTerminal." + details
        );
    }

    return Object.freeze({ resolve });
}

const runtime = createBashRuntimeResolver();

function getBashRuntime() {
    return runtime.resolve();
}

module.exports = {
    createBashRuntimeResolver, getBashRuntime,
    parseBashVersion, BASH_CANDIDATES, PROBE_TIMEOUT_MS
};