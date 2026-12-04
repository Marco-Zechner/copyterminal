(() => {
    function describePlatform(platform) {
        const windows = platform === "win32";
        const linux = platform === "linux";

        return Object.freeze({
            platform,
            name: windows ? "powershell" : linux ? "bash" : null,
            language: windows ? "powershell" : linux ? "bash" : null,
            workspaceLabel: linux ? "Bash" : "Shell",
            nativeScriptTool: windows ? "pwsh" : linux ? "bash" : null,
            unavailableScriptTool: windows ? "bash" : linux ? "pwsh" : null
        });
    }

    function formatRuntimeMetadata(info) {
        return [
            `platform: ${info?.platform ?? "unknown"}`,
            `runtime: ${info?.name ?? "unknown"}`,
            `runtime-version: ${info?.ok === false ? "unavailable" : info?.version ?? "unknown"}`
        ];
    }

    const api = Object.freeze({ describePlatform, formatRuntimeMetadata });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.RuntimeMetadata = api;
    }
})();