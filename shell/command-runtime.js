const { describePlatform } = require("./runtime-metadata");
const { getPowerShellRuntime } = require("./runtime");
const { createPowerShellRun, attachPowerShellStreams } = require("./powershell");
const { getBashRuntime } = require("./bash-runtime");
const { createBashRun, attachBashStreams } = require("./bash");

const COMMAND_TYPES = new Set(["shell", "exec", "git", "pwsh", "bash"]);

function selectRuntimeName(commandType, platform = process.platform) {
    if (!COMMAND_TYPES.has(commandType)) {
        throw new Error(`Unknown command runtime type: ${String(commandType)}`);
    }

    if (platform !== "win32" && platform !== "linux") {
        throw new Error(`Command execution is unsupported on platform: ${platform}`);
    }

    if (commandType === "pwsh" && platform !== "win32") {
        throw new Error("The pwsh tool is unavailable on Linux. Use bash for native Linux scripts.");
    }

    if (commandType === "bash" && platform !== "linux") {
        throw new Error("The bash tool is unavailable on Windows. Use pwsh for native Windows scripts.");
    }

    return platform === "win32" ? "powershell" : "bash";
}

function getCommandRuntime(commandType) {
    const name = selectRuntimeName(commandType);

    if (name === "powershell") {
        const runtime = getPowerShellRuntime();

        return Object.freeze({
            name,
            platform: process.platform,
            executable: runtime.executable,
            version: runtime.version,
            prepare: createPowerShellRun,
            attachStreams: attachPowerShellStreams
        });
    }

    const runtime = getBashRuntime();

    return Object.freeze({
        name,
        platform: process.platform,
        executable: runtime.executable,
        version: runtime.version,
        prepare: createBashRun,
        attachStreams: attachBashStreams
    });
}

function getRuntimeInfo() {
    const profile = describePlatform(process.platform);

    try {
        const runtime = getCommandRuntime("shell");

        return {
            ...profile, ok: true,
            executable: runtime.executable, version: runtime.version
        };
    } catch (error) {
        return { ...profile, ok: false, error: error.message };
    }
}

module.exports = { selectRuntimeName, getCommandRuntime, getRuntimeInfo };