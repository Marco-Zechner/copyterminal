const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SUPPORTED_MAJOR = 7;
const SUPPORTED_MINOR = 6;
const PROBE_TIMEOUT_MS = 8000;

function getCandidates(env) {
    const candidates = new Map();

    for (const directory of [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]]) {
        if (typeof directory !== "string" || !/^[a-z]:[\\/]/i.test(directory)) continue;

        const executable = path.win32.join(directory, "PowerShell", "7", "pwsh.exe");

        candidates.set(executable.toLowerCase(), executable);
    }

    return [...candidates.values()];
}

function inspectExecutable(executable) {
    try {
        const canonical = fs.realpathSync.native(executable);

        return fs.statSync(canonical).isFile() ? canonical : null;
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;

        throw error;
    }
}

function probeExecutable(executable) {
    const result = spawnSync(executable, [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        '[Console]::WriteLine("$($PSVersionTable.PSVersion)|$($PSVersionTable.PSEdition)")'
    ], {
        cwd: path.win32.dirname(executable),
        windowsHide: true,
        encoding: "utf8",
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
    });

    if (result.error) throw result.error;

    if (result.status !== 0) {
        throw new Error(`PowerShell version probe exited with code ${result.status}.`);
    }

    return result.stdout.trim();
}

function parseVersion(output) {
    if (typeof output !== "string") {
        throw new Error("Invalid PowerShell version response.");
    }

    const match = /^(\d+)\.(\d+)\.(\d+)\|Core$/.exec(output.trim());

    if (!match) {
        throw new Error(`Unsupported PowerShell runtime: ${output.trim().slice(0, 200)}`);
    }

    const [, major, minor, patch] = match.map(Number);

    if (major !== SUPPORTED_MAJOR || minor !== SUPPORTED_MINOR || !Number.isSafeInteger(patch)) {
        throw new Error(
            `PowerShell ${major}.${minor}.${patch} is unsupported. ` +
            `PowerShell ${SUPPORTED_MAJOR}.${SUPPORTED_MINOR} LTS is required.`
        );
    }

    return {
        version: `${major}.${minor}.${patch}`,
        edition: "Core",
        major, minor, patch
    };
}

function createRuntimeResolver({
    platform = process.platform,
    env = process.env,
    inspect = inspectExecutable,
    probe = probeExecutable
} = {}) {
    let cached = null;

    function resolve() {
        if (cached) return cached;

        if (platform !== "win32") {
            throw new Error("CopyTerminal currently requires Windows and PowerShell 7.6 LTS.");
        }

        const failures = [];
        const observed = new Set();

        for (const candidate of getCandidates(env)) {
            try {
                const executable = inspect(candidate);

                if (!executable) continue;

                if (!/^[a-z]:[\\/]/i.test(executable)) {
                    throw new Error("Runtime discovery returned a non-absolute executable path.");
                }

                const key = executable.toLowerCase();

                if (observed.has(key)) continue;

                observed.add(key);

                const version = parseVersion(probe(executable));

                cached = Object.freeze({ executable, ...version });

                return cached;
            } catch (error) {
                failures.push(`${candidate}: ${error.message}`);
            }
        }

        const details = failures.length ? `\n${failures.join("\n")}` : "";

        throw new Error(
            "PowerShell 7.6 LTS could not be located or validated. " +
            "Install the official Windows MSI distribution of PowerShell and restart CopyTerminal. " +
            "Windows PowerShell 5.1 is not a supported fallback." + details
        );
    }

    return Object.freeze({ resolve });
}

const runtime = createRuntimeResolver();

function getPowerShellRuntime() {
    return runtime.resolve();
}

module.exports = {
    createRuntimeResolver, getPowerShellRuntime,
    getCandidates, parseVersion, PROBE_TIMEOUT_MS
};