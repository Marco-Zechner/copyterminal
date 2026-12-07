const { execFile } = require("node:child_process");
const path = require("node:path");

const { getCommandRuntime } = require("../shell/command-runtime");

const MAX_SCRIPT_BYTES = 32 * 1024;
const POWERSHELL_TIMEOUT_MS = 5000;
const MAX_PARSER_OUTPUT_BYTES = 8 * 1024;

const GENERATED_DIRECTORIES = new Set([
    "build", "dist", "out", "generated", "coverage", "node_modules",
    "tmp", "temp", "fixtures", "vendor", ".git"
]);

const TEXT_FILE_EXTENSION = /\.(?:js|cjs|mjs|jsx|ts|tsx|py|java|kt|kts|cs|c|h|cpp|hpp|rs|go|rb|php|lua|sh|ps1|psm1|css|scss|html|xml|json|yaml|yml|toml|ini|md|txt|sql)$/i;

const OBSERVATIONS = Object.freeze({
    "write-text": Object.freeze({
        suggestedTools: Object.freeze(["write", "replace"]),
        reason: "A simple literal text write targets a likely source or documentation file. Prefer a guarded write or replacement when appropriate."
    }),
    "append-text": Object.freeze({
        suggestedTools: Object.freeze(["replace", "overwrite-lines"]),
        reason: "A simple literal text append targets a likely source or documentation file. Consider an exact guarded edit."
    }),
    "replace-text": Object.freeze({
        suggestedTools: Object.freeze(["replace"]),
        reason: "A simple literal substitution targets a likely source or documentation file. Consider the guarded replace tool."
    })
});

function isCandidatePath(value, windows = false) {
    if (typeof value !== "string" || !value || value.length > 512) return false;

    const normalized = (windows ? value.replace(/\\/g, "/") : value).replace(/^\.\//, "");

    if (!normalized || normalized.startsWith("/") || normalized.includes("\\")) return false;

    const parts = normalized.split("/");

    if (parts.some(part => !/^[a-zA-Z0-9_.-]+$/.test(part)
        || part === "." || part === "..")) {
        return false;
    }

    if (parts.slice(0, -1).some(part => GENERATED_DIRECTORIES.has(part.toLowerCase()))) {
        return false;
    }

    const filename = parts.at(-1);

    if (/(?:^|[.-])(?:generated|min)(?:[.-]|$)/i.test(filename)) return false;

    return TEXT_FILE_EXTENSION.test(filename);
}

function observation(tool, operation) {
    const details = OBSERVATIONS[operation];

    return Object.freeze({
        detector: "native-file-tool", tool, operation,
        suggestedTools: details.suggestedTools,
        reason: details.reason
    });
}

function literalBashPath(value) {
    if (/^'[^'\r\n]+'$/.test(value)) return value.slice(1, -1);
    if (/^[a-zA-Z0-9_./-]+$/.test(value)) return value;
    return null;
}

// A deliberately narrow first detector. The complete script must be
// expressible as one ordinary literal write, append or substitution.
// Do not attempt to resolve variables, aliases, functions or shell state.
function classifyBashCandidate(source) {
    const text = source.trim();

    if (!text || /[\r\n]/.test(text)) return null;

    let match = /^(?:echo[ \t]+'[^']*'|printf[ \t]+'%s(?:\\n)?'[ \t]+'[^']*')[ \t]*(>>?)[ \t]*(.+)$/.exec(text);

    if (match) {
        const target = literalBashPath(match[2]);

        if (!isCandidatePath(target)) return null;

        return match[1] === ">>" ? "append-text" : "write-text";
    }

    // Only ordinary literal substitutions, not regular expressions,
    // shell expansions, sed programs, backups or multiple target files.
    match = /^sed[ \t]+-i[ \t]+'s\/[a-zA-Z0-9_ -]+\/[a-zA-Z0-9_ -]*\/g?'[ \t]+(.+)$/.exec(text);

    if (match && isCandidatePath(literalBashPath(match[1]))) {
        return "replace-text";
    }

    return null;
}

async function inspectBash(source, signal) {
    const operation = classifyBashCandidate(source);

    if (!operation) return null;

    signal?.throwIfAborted();

    const syntax = await import("sh-syntax/sync");

    signal?.throwIfAborted();

    let ast;

    try {
        ast = syntax.parse(source, {
            variant: syntax.LangVariant.LangBash,
            keepComments: false
        });
    } catch {
        return null;
    }

    let calls = 0;

    syntax.walk(ast, node => {
        signal?.throwIfAborted();
        if (node.type === "CallExpr") calls++;
    });

    return calls === 1 ? observation("bash", operation) : null;
}

// This is fixed application-owned parser code. The inspected source is
// passed through stdin as data and is never executed, dot-sourced,
// interpolated into this program or passed to Invoke-Expression.
const POWERSHELL_PARSER = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$source = [Console]::In.ReadToEnd()
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)

if ($errors.Count -ne 0 -or $null -eq $ast.EndBlock) { return }
if ($ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock -or $ast.CleanBlock) { return }
if ($ast.EndBlock.Traps.Count -ne 0 -or $ast.EndBlock.Statements.Count -ne 1) { return }

$statement = $ast.EndBlock.Statements[0]

if ($statement -isnot [System.Management.Automation.Language.PipelineAst]) { return }
if ($statement.Background -or $statement.PipelineElements.Count -ne 1) { return }

$element = $statement.PipelineElements[0]

if ($element.Redirections.Count -ne 0) { return }

$target = $null
$operation = $null

if ($element -is [System.Management.Automation.Language.CommandAst]) {
    if ($element.InvocationOperator -ne [System.Management.Automation.Language.TokenKind]::Unknown) { return }

    $name = $element.GetCommandName()

    if ($name -notin @('Set-Content', 'Add-Content')) { return }

    $parameters = @{}
    $elements = $element.CommandElements

    for ($i = 1; $i -lt $elements.Count; $i++) {
        $parameter = $elements[$i]

        if ($parameter -isnot [System.Management.Automation.Language.CommandParameterAst]) { return }

        $key = $parameter.ParameterName

        if ($parameters.ContainsKey($key)) { return }

        if ($key -eq 'NoNewline') {
            if ($null -ne $parameter.Argument) { return }
            $parameters[$key] = $true
            continue
        }

        if ($key -notin @('LiteralPath', 'Path', 'Value', 'Encoding')) { return }

        $argument = $parameter.Argument

        if ($null -eq $argument) {
            $i++
            if ($i -ge $elements.Count) { return }
            $argument = $elements[$i]
        }

        if ($argument -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) { return }

        $parameters[$key] = $argument.Value
    }

    if (-not $parameters.ContainsKey('Value')) { return }

    if ($parameters.ContainsKey('Encoding') -and $parameters['Encoding'] -notin @('utf8', 'utf8NoBOM')) { return }

    $hasLiteralPath = $parameters.ContainsKey('LiteralPath')
    $hasPath = $parameters.ContainsKey('Path')

    if ($hasLiteralPath -eq $hasPath) { return }

    $target = if ($hasLiteralPath) { $parameters['LiteralPath'] } else { $parameters['Path'] }
    $operation = if ($name -eq 'Add-Content') { 'append-text' } else { 'write-text' }
} elseif ($element -is [System.Management.Automation.Language.CommandExpressionAst]) {
    $expression = $element.Expression

    if ($expression -isnot [System.Management.Automation.Language.InvokeMemberExpressionAst]) { return }
    if (-not $expression.Static) { return }
    if ($expression.Expression -isnot [System.Management.Automation.Language.TypeExpressionAst]) { return }
    if ($expression.Expression.TypeName.FullName -notin @('IO.File', 'System.IO.File')) { return }
    if ($expression.Member -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) { return }

    $member = $expression.Member.Value

    if ($member -notin @('WriteAllText', 'AppendAllText')) { return }
    if ($expression.Arguments.Count -ne 2) { return }

    foreach ($argument in $expression.Arguments) {
        if ($argument -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) { return }
    }

    $target = $expression.Arguments[0].Value
    $operation = if ($member -eq 'AppendAllText') { 'append-text' } else { 'write-text' }
} else {
    return
}

if ([string]::IsNullOrEmpty($target) -or $null -eq $operation) { return }

[Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{
    target = $target
    operation = $operation
}))
`;

const POWERSHELL_ENCODED_PARSER = Buffer.from(POWERSHELL_PARSER, "utf16le").toString("base64");

async function inspectPowerShell(source, signal) {
    // Skip clearly irrelevant scripts before launching a parser process.
    if (!/^\s*(?:Set-Content\b|Add-Content\b|\[(?:System\.)?IO\.File\]\s*::\s*(?:WriteAllText|AppendAllText)\b)/i.test(source)) {
        return null;
    }

    if (process.platform !== "win32") return null;

    signal?.throwIfAborted();

    const runtime = getCommandRuntime("shell");

    if (!["powershell", "pwsh"].includes(runtime.name) || typeof runtime.executable !== "string") {
        throw new Error("Native PowerShell reminder parser is unavailable.");
    }

    const result = await new Promise((resolve, reject) => {
        const child = execFile(runtime.executable, [
            "-NoLogo", "-NoProfile", "-NonInteractive",
            "-EncodedCommand", POWERSHELL_ENCODED_PARSER
        ], {
            cwd: path.dirname(runtime.executable),
            windowsHide: true,
            encoding: "utf8",
            timeout: POWERSHELL_TIMEOUT_MS,
            maxBuffer: MAX_PARSER_OUTPUT_BYTES,
            signal
        }, (error, stdout) => {
            if (signal?.aborted) {
                try {
                    signal.throwIfAborted();
                } catch (reason) {
                    reject(reason);
                }
                return;
            }

            // Do not publish native diagnostics or the inspected source.
            if (error) {
                reject(new Error("Native PowerShell reminder parsing did not complete."));
                return;
            }

            const text = stdout.replace(/^\uFEFF/, "").trim();

            if (!text) {
                resolve(null);
                return;
            }

            try {
                resolve(JSON.parse(text));
            } catch {
                reject(new Error("Native PowerShell reminder parser returned invalid metadata."));
            }
        });

        child.stdin.on("error", () => {});
        child.stdin.end(source, "utf8");
    });

    signal?.throwIfAborted();

    if (!result || !Object.hasOwn(OBSERVATIONS, result.operation)
        || !isCandidatePath(result.target, true)) {
        return null;
    }

    return observation("pwsh", result.operation);
}

async function detectNativeFileTool(module, { signal } = {}) {
    signal?.throwIfAborted();

    if (!module || module.dynamicTool === true || !["bash", "pwsh"].includes(module.type)
        || typeof module.value !== "string" || !module.value.trim()
        || module.value.includes("\0") || Buffer.byteLength(module.value, "utf8") > MAX_SCRIPT_BYTES) {
        return null;
    }

    return module.type === "bash"
        ? inspectBash(module.value, signal)
        : inspectPowerShell(module.value, signal);
}

module.exports = {
    detectNativeFileTool,
    MAX_SCRIPT_BYTES,
    POWERSHELL_TIMEOUT_MS
};