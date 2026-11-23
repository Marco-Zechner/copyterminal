const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function createEnglishEnvironment() {
    return {
        ...process.env,
        LANG: "C",
        LANGUAGE: "en",
        LC_ALL: "C",
        LC_MESSAGES: "C"
    };
}

function createPowerShellRun(script) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-"));
    const scriptPath = path.join(directory, "command.ps1");
    const bootstrapPath = path.join(directory, "bootstrap.ps1");

    const bootstrapSource = [
        "$__copyTerminalCulture = [System.Globalization.CultureInfo]::GetCultureInfo('en-US')",
        "[System.Threading.Thread]::CurrentThread.CurrentCulture = $__copyTerminalCulture",
        "[System.Threading.Thread]::CurrentThread.CurrentUICulture = $__copyTerminalCulture",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "$OutputEncoding = [Console]::OutputEncoding",
        "try {",
        "    & $args[0] | Out-Default",
        "} catch {",
        "    [Console]::Error.WriteLine($_.ToString())",
        "    exit 1",
        "}",
        "$__copyTerminalExitCode = $LASTEXITCODE",
        "if ($null -eq $__copyTerminalExitCode) { exit 0 }",
        "exit $__copyTerminalExitCode"
    ].join("\r\n") + "\r\n";

    try {
        // BOM is intentional for Windows PowerShell 5.1 UTF-8 detection.
        fs.writeFileSync(scriptPath, "\uFEFF" + String(script ?? ""), "utf8");
        fs.writeFileSync(bootstrapPath, "\uFEFF" + bootstrapSource, "utf8");
    } catch (error) {
        fs.rmSync(directory, { recursive: true, force: true });
        throw error;
    }

    let cleaned = false;

    function cleanup() {
        if (cleaned) return;
        cleaned = true;
        fs.rmSync(directory, { recursive: true, force: true });
    }

    return {
        args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", bootstrapPath, scriptPath],
        env: createEnglishEnvironment(),
        cleanup
    };
}

module.exports = { createPowerShellRun, createEnglishEnvironment };