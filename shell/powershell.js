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

function createPowerShellRun(script, { nativeInteraction = false, rejectDirectRg = false } = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-"));
    const scriptPath = path.join(directory, "command.ps1");
    const bootstrapPath = path.join(directory, "bootstrap.ps1");

    // Inspect the actual PowerShell AST before executing an exec script.
    // This is a workflow restriction, not a sandbox or dynamic resolver.
    const execGuard = rejectDirectRg ? [
        "    & {",
        "        param($scriptPath)",
        "        $tokens = $null",
        "        $parseErrors = $null",
        "        $ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)",
        "        if ($parseErrors.Count -eq 0) {",
        "            $commands = @($ast.FindAll({",
        "                param($node)",
        "                if ($node -isnot [System.Management.Automation.Language.CommandAst]) { return $false }",
        "                $name = $node.GetCommandName()",
        "                if ([string]::IsNullOrEmpty($name)) { return $false }",
        "                return ([System.IO.Path]::GetFileName($name) -in @('rg', 'rg.exe'))",
        "            }, $true))",
        "            if ($commands.Count -gt 0) {",
        "                throw 'Direct ripgrep invocations are not allowed in exec. Use the rg tool with an explicit path, or pwsh for intentional stdin searches.'",
        "            }",
        "        }",
        "    } $args[0]"
    ] : [];

    const bootstrapSource = [
        "$__copyTerminalCulture = [System.Globalization.CultureInfo]::GetCultureInfo('en-US')",
        "[System.Threading.Thread]::CurrentThread.CurrentCulture = $__copyTerminalCulture",
        "[System.Threading.Thread]::CurrentThread.CurrentUICulture = $__copyTerminalCulture",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "$OutputEncoding = [Console]::OutputEncoding",
        ...(nativeInteraction ? [
            "$ErrorActionPreference = 'Stop'",
            "$PSNativeCommandUseErrorActionPreference = $false",
            "try {",
            ...execGuard,
            "    & $args[0]",
            "} catch {",
            "    [Console]::Error.WriteLine()",
            "    [Console]::Error.WriteLine('[CopyTerminal diagnostic] ' + (ConvertTo-Json -InputObject @{ type = 'error'; message = $_.ToString() } -Compress))",
            "    [Console]::Out.WriteLine(\"[PowerShell error] \" + $_.ToString())",
            "    exit 1",
            "}"
        ] : [
        "try {",
        ...execGuard,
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
        "}"
        ]),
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
    let ordinaryLine = false;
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
        let offset = 0;

        while (offset < text.length) {
            const newline = text.indexOf("\n", offset);
            const completeLine = newline !== -1;
            const segment = text.slice(offset, completeLine ? newline + 1 : text.length);

            offset += segment.length;

            if (ordinaryLine) {
                // This line cannot be a diagnostic record. Forward it
                // immediately without waiting for its terminating newline.
                emit(segment, "processed", "stderr");
            } else {
                buffer += segment;

                if (buffer.startsWith(tag)) {
                    // A tagged diagnostic record requires complete JSON.
                    if (completeLine) {
                        const ending = buffer.endsWith("\r\n") ? "\r\n" : "\n";
                        const line = buffer.slice(0, -ending.length);

                        buffer = "";
                        processLine(line, ending);
                    }
                } else if (completeLine || !tag.startsWith(buffer)) {
                    // The accumulated text no longer matches the diagnostic
                    // prefix, so it is safe to stream the entire line.
                    const ordinary = buffer;

                    buffer = "";
                    ordinaryLine = !completeLine;

                    emit(ordinary, "processed", "stderr");
                }
            }

            if (completeLine) {
                ordinaryLine = false;
            }
        }

        if (final && buffer) {
            const remaining = buffer;

            buffer = "";
            processLine(remaining, "");
        }

        if (final) ordinaryLine = false;
    }

    child.stdout.on("data", chunk => emit(stdout.write(chunk)));
    child.stderr.on("data", chunk => feed(stderr.write(chunk)));
    return {
        finish() { emit(stdout.end()); feed(stderr.end(), true); return error; }
    };
}

module.exports = { createPowerShellRun, createEnglishEnvironment, attachPowerShellStreams };