const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");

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
        "    & $args[0] *>&1 | ForEach-Object {",
        "        $__copyTerminalObject = $_",
        "        if ($__copyTerminalObject -is [System.Management.Automation.ErrorRecord]) {",
        "            $__copyTerminalRaw = ConvertTo-Json -InputObject @{ type = 'System.Management.Automation.ErrorRecord'; value = @{ FullyQualifiedErrorId = [string]$__copyTerminalObject.FullyQualifiedErrorId; TargetObject = [string]$__copyTerminalObject.TargetObject; Exception = @{ Message = [string]$__copyTerminalObject.Exception.Message } } } -Depth 4 -Compress",
        "            [Console]::Error.WriteLine('[CopyTerminal diagnostic] ' + $__copyTerminalRaw)",
        "        }",
        "        $__copyTerminalObject",
        "    } | Out-Default",
        "} catch {",
        "    [Console]::Error.WriteLine('[CopyTerminal diagnostic] ' + (ConvertTo-Json -InputObject @{ type = 'error'; message = $_.ToString() } -Compress))",
        "    [Console]::Out.WriteLine(\"[PowerShell error] \" + $_.ToString())",
        "    exit 1",
        "}",
        "$__copyTerminalExitCode = $LASTEXITCODE",
        "if ($null -eq $__copyTerminalExitCode) { exit 0 }",
        "exit $__copyTerminalExitCode"
    ].join("\r\n") + "\r\n";

    try {
        // Keep script encoding explicitly UTF-8 with BOM.
        // PowerShell 7 supports this encoding directly.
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

// stdout contains Out-Default's human-readable text. Only explicitly tagged stderr is diagnostic.
function attachPowerShellStreams(child, onOutput, onOriginalOutput) {
    const stdout = new StringDecoder("utf8");
    const stderr = new StringDecoder("utf8");
    const tag = "[CopyTerminal diagnostic] ";
    let buffer = "";
    let error = null;

    function emit(text, stream = "processed", source = "stdout") {
        if (!text) return;

        if (stream === "processed") {
            onOriginalOutput?.(text, source);
        }

        onOutput(text, { stream });
    }

    function processLine(line, ending) {
        if (line.startsWith(tag)) {
            const json = line.slice(tag.length);
            try {
                const record = JSON.parse(json);
                const value = record.value || {};
                const native = /NativeCommandError/i.test(String(value.FullyQualifiedErrorId || ""));
                if (record.type === "error" || (/ErrorRecord/i.test(String(record.type)) && !native)) {
                    error ||= String(record.message || value.Exception?.Message || value.TargetObject || "PowerShell error");
                }
                emit(json + ending, "diagnostic");
                return;
            } catch {} // Preserve malformed/non-protocol stderr as visible text.
        }
        emit(line + ending, "processed", "stderr");
    }

    function feed(text, final = false) {
        buffer += text;
        let end;
        while ((end = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            processLine(line.endsWith("\r") ? line.slice(0, -1) : line, line.endsWith("\r") ? "\r\n" : "\n");
        }
        if (final && buffer) { processLine(buffer, ""); buffer = ""; }
    }

    child.stdout.on("data", chunk => emit(stdout.write(chunk)));
    child.stderr.on("data", chunk => feed(stderr.write(chunk)));
    return {
        finish() { emit(stdout.end()); feed(stderr.end(), true); return error; }
    };
}

module.exports = { createPowerShellRun, createEnglishEnvironment, attachPowerShellStreams };