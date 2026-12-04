const path = require("node:path");
const { execFile } = require("node:child_process");
const { createEnglishEnvironment } = require("./powershell");
const { getPowerShellRuntime } = require("./runtime");
const { runBashParser } = require("./bash-diagnostics");

const MAX_SOURCE_LENGTH = 256 * 1024;
const MAX_DIAGNOSTICS = 100;
const TIMEOUT_MS = 8000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

const PARSER_COMMAND = [
    "$ErrorActionPreference = 'Stop'",
    "$culture = [System.Globalization.CultureInfo]::GetCultureInfo('en-US')",
    "[System.Threading.Thread]::CurrentThread.CurrentCulture = $culture",
    "[System.Threading.Thread]::CurrentThread.CurrentUICulture = $culture",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$encodedSource = [Console]::In.ReadToEnd()",
    "$source = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String($encodedSource))",
    "$tokens = $null",
    "$errors = $null",
    "$null = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)",
    "$count = [Math]::Min($errors.Count, 100)",
    "$diagnostics = @(for ($i = 0; $i -lt $count; $i++) {",
    "    $item = $errors[$i]",
    "    $message = [string]$item.Message",
    "    if ($message.Length -gt 1000) { $message = $message.Substring(0, 1000) }",
    "    @{",
    "        severity = 'error'",
    "        code = [string]$item.ErrorId",
    "        message = $message",
    "        start = [int]$item.Extent.StartOffset",
    "        end = [int]$item.Extent.EndOffset",
    "        incomplete = [bool]$item.IncompleteInput",
    "    }",
    "})",
    "$result = @{ ok = $true; diagnostics = $diagnostics; omitted = $errors.Count - $count }",
    "$json = Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $result -Depth 5 -Compress",
    "[Console]::Out.WriteLine($json)"
].join("\r\n");

const ENCODED_COMMAND = Buffer.from(PARSER_COMMAND, "utf16le").toString("base64");

function unavailable(error) {
    return { ok: false, error };
}

// Some language features can require parse-time access to modules,
// assemblies or DSC resources. Do not send these to a live validator.
//
// Deliberately conservative: this check also matches occurrences in
// strings and comments. It is not intended to be another parser.
function requiresExternalParseContext(source) {
    const conservative = source.replace(/`\r\n|`[\r\n]|`/g, "");

    return /using|configuration|import-dscresource|#\s*requires/iu.test(conservative);
}

function normalizeResult(result, sourceLength) {
    if (!result || result.ok !== true || !Array.isArray(result.diagnostics)
        || result.diagnostics.length > MAX_DIAGNOSTICS
        || !Number.isSafeInteger(result.omitted) || result.omitted < 0) {
        return unavailable("PowerShell validator returned an invalid response.");
    }

    const diagnostics = [];

    for (const diagnostic of result.diagnostics) {
        if (!diagnostic || diagnostic.severity !== "error"
            || typeof diagnostic.message !== "string"
            || typeof diagnostic.code !== "string"
            || typeof diagnostic.incomplete !== "boolean"
            || !Number.isSafeInteger(diagnostic.start)
            || !Number.isSafeInteger(diagnostic.end)
            || diagnostic.start < 0
            || diagnostic.end < diagnostic.start
            || diagnostic.end > sourceLength) {
            return unavailable("PowerShell validator returned an invalid source range.");
        }

        diagnostics.push({
            severity: "error",
            code: diagnostic.code,
            message: diagnostic.message,
            start: diagnostic.start,
            end: diagnostic.end,
            incomplete: diagnostic.incomplete
        });
    }

    return { ok: true, diagnostics, omitted: result.omitted };
}

function runParser(source, signal) {
    let runtime;

    try {
        runtime = getPowerShellRuntime();
    } catch (error) {
        return Promise.resolve(unavailable(error.message));
    }

    if (signal.aborted) {
        return Promise.resolve(unavailable("PowerShell validation cancelled."));
    }

    const executable = runtime.executable;
    const directory = path.dirname(executable);
    const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED_COMMAND];

    return new Promise(resolve => {
        let child;

        try {
            child = execFile(executable, args, {
                cwd: directory,
                env: {
                    ...createEnglishEnvironment(),
                    PSModulePath: path.join(directory, "Modules")
                },
                windowsHide: true,
                encoding: "utf8",
                timeout: TIMEOUT_MS,
                maxBuffer: MAX_OUTPUT_BYTES,
                signal
            }, (error, stdout) => {
                if (signal.aborted) {
                    resolve(unavailable("PowerShell validation cancelled."));
                    return;
                }

                if (error) {
                    resolve(unavailable(error.killed
                        ? "PowerShell validation exceeded its time limit."
                        : "PowerShell validator could not complete."));
                    return;
                }

                try {
                    const result = JSON.parse(stdout.replace(/^\uFEFF/, "").trim());

                    resolve(normalizeResult(result, source.length));
                } catch {
                    resolve(unavailable("PowerShell validator returned an unreadable response."));
                }
            });
        } catch {
            resolve(unavailable("PowerShell validator could not start."));
            return;
        }

        // Source is transported as data through stdin, not appended to
        // the command line, interpolated into a script or invoked.
        child.stdin.on("error", () => {
            // execFile's completion handler owns process failure reporting.
        });

        child.stdin.end(Buffer.from(source, "utf16le").toString("base64"));
    });
}

function createShellDiagnosticService({
    platform = process.platform,
    execute = platform === "linux" ? runBashParser : runParser
} = {}) {
    const runtimeName = platform === "linux" ? "Bash" : "PowerShell";
    let active = null;
    let disposed = false;

    async function diagnose(source) {
        if (disposed) return unavailable(`${runtimeName} validator is closed.`);

        if (typeof source !== "string") {
            return unavailable("Diagnostic input must be text.");
        }

        if (source.length > MAX_SOURCE_LENGTH) {
            return unavailable(`Live ${runtimeName} validation is limited to ${MAX_SOURCE_LENGTH.toLocaleString()} source characters.`);
        }

        if (!source.trim()) {
            return { ok: true, diagnostics: [], omitted: 0 };
        }

        if (platform !== "linux" && requiresExternalParseContext(source)) {
            return unavailable("Live validation skipped: source may require external PowerShell parse-time context.");
        }

        // Limit the main process to one active validator. The renderer
        // will coalesce edits and request the newest source afterward.
        if (active) {
            return unavailable(`${runtimeName} validator is busy.`);
        }

        const controller = new AbortController();
        active = controller;

        try {
            const result = await execute(source, controller.signal);

            if (controller.signal.aborted) {
                return unavailable(`${runtimeName} validation cancelled.`);
            }

            return result;
        } catch {
            return unavailable(`${runtimeName} validator could not complete.`);
        } finally {
            if (active === controller) active = null;
        }
    }

    function dispose() {
        if (disposed) return;

        disposed = true;
        active?.abort();
    }

    return Object.freeze({ diagnose, dispose });
}

module.exports = {
    createShellDiagnosticService,
    normalizeResult,
    requiresExternalParseContext,
    MAX_SOURCE_LENGTH,
    MAX_DIAGNOSTICS,
    TIMEOUT_MS
};