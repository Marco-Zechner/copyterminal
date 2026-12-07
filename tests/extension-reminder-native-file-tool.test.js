const test = require("node:test");
const assert = require("node:assert/strict");

const { detectNativeFileTool, MAX_SCRIPT_BYTES } = require("../extensions/reminder-native-file-tool");

function detect(type, value, options = {}) {
    return detectNativeFileTool({ type, value }, options);
}

function verifyObservation(result, tool, operation, suggestedTools) {
    assert.ok(result, `Expected a ${tool} ${operation} observation.`);
    assert.equal(result.detector, "native-file-tool");
    assert.equal(result.tool, tool);
    assert.equal(result.operation, operation);
    assert.deepEqual(result.suggestedTools, suggestedTools);
    assert.equal(typeof result.reason, "string");
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.suggestedTools));
    assert.deepEqual(Object.keys(result).sort(), [
        "detector", "operation", "reason", "suggestedTools", "tool"
    ]);
}

test("Bash detects simple literal writes and appends to likely text files", async () => {
    for (const source of [
        "echo 'Example documentation' > README.md",
        "printf '%s\\n' 'const value = 2;' > src/example.js",
        "printf '%s' 'literal content' > 'src/example.ts'",
        "\n  echo 'Example' > ./src/example.py\n"
    ]) {
        verifyObservation(await detect("bash", source), "bash", "write-text", ["write", "replace"]);
    }

    verifyObservation(await detect("bash", "echo 'additional text' >> README.md"),
        "bash", "append-text", ["replace", "overwrite-lines"]);
});

test("Bash detects only narrow literal in-place substitutions", async () => {
    for (const source of [
        "sed -i 's/old/new/g' src/example.js",
        "sed -i 's/old text/new text/' README.md",
        "sed -i 's/remove me//' notes.txt"
    ]) {
        verifyObservation(await detect("bash", source), "bash", "replace-text", ["replace"]);
    }

    for (const source of [
        "sed -i 's/.*$/replacement/' src/example.js",
        "sed -i 's/old/& suffix/' src/example.js",
        "sed -i.bak 's/old/new/' src/example.js",
        "sed -i 's/old/new/' src/one.js src/two.js",
        "sed -i 's/old/new/;s/a/b/' src/example.js",
        "sed -i 's/old/new/' \"$target\""
    ]) {
        assert.equal(await detect("bash", source), null, source);
    }
});

test("Bash ignores comments, quoted examples, computed paths and legitimate complex scripts", async () => {
    for (const source of [
        "# echo 'content' > README.md",
        "echo \"echo 'content' > README.md\"",
        "printf '%s' \"$(generate)\" > README.md",
        "echo 'content' > \"$target\"",
        "echo 'content' > ../outside.js",
        "echo 'content' > /tmp/outside.js",
        "echo 'content' > src/*.js",
        "echo 'content' > README.md; echo finished",
        "echo 'content' > README.md && git status",
        "echo 'content' > README.md # inline comment",
        "echo 'content' | tee README.md",
        "for file in *.js; do sed -i 's/old/new/' \"$file\"; done",
        "npm run build",
        "node generate-report.js",
        "mkdir -p build\nprintf '%s' 'content' > build/report.json",
        "echo 'unterminated > README.md"
    ]) {
        assert.equal(await detect("bash", source), null, source);
    }
});

test("The detector avoids conventional generated artifacts, dependency paths and non-text outputs", async () => {
    for (const target of [
        "dist/bundle.js", "build/report.json", "coverage/result.json",
        "generated/schema.ts", "src/generated/output.js", "node_modules/package/index.js",
        "fixtures/input.txt", "vendor/library.js", "tmp/result.txt",
        "src/schema.generated.ts", "src/bundle.min.js", "image.png", "report.pdf",
        "archive.zip", "src/file"
    ]) {
        assert.equal(await detect("bash", `echo 'content' > ${target}`), null, target);
    }
});

test("PowerShell detects literal cmdlet and static file-method writes without evaluating source", {
    skip: process.platform !== "win32" ? "Native PowerShell Agent platform only." : false
}, async () => {
    for (const source of [
        "Set-Content -LiteralPath 'src/example.js' -Value 'const value = 2;'",
        "Set-Content -Path 'README.md' -Value 'Documentation' -Encoding utf8",
        "Set-Content -LiteralPath 'src\\example.ts' -Value 'literal' -NoNewline",
        "Set-Content -LiteralPath 'README.md' -Value @'\n# Example\nMore content.\n'@",
        "[IO.File]::WriteAllText('README.md', 'literal content')",
        "[System.IO.File]::WriteAllText('src\\example.py', 'print(1)')"
    ]) {
        verifyObservation(await detect("pwsh", source), "pwsh", "write-text", ["write", "replace"]);
    }

    for (const source of [
        "Add-Content -LiteralPath 'README.md' -Value 'More documentation'",
        "[IO.File]::AppendAllText('README.md', 'More documentation')"
    ]) {
        verifyObservation(await detect("pwsh", source), "pwsh", "append-text", ["replace", "overwrite-lines"]);
    }
});

test("PowerShell ignores comments, computed operations, additional statements and generated output", {
    skip: process.platform !== "win32" ? "Native PowerShell Agent platform only." : false
}, async () => {
    for (const source of [
        "# Set-Content -LiteralPath 'README.md' -Value 'Example'",
        "Write-Output \"Set-Content -LiteralPath 'README.md' -Value 'Example'\"",
        "Set-Content -LiteralPath $target -Value 'Example'",
        "Set-Content -LiteralPath 'README.md' -Value (Get-Content 'other.md')",
        "Set-Content -LiteralPath 'README.md' -Value \"Value: $variable\"",
        "Set-Content -LiteralPath 'README.md' -Value \"$(throw 'must not execute')\"",
        "Set-Content -LiteralPath '../outside.js' -Value 'Example'",
        "Set-Content -LiteralPath 'C:\\outside.js' -Value 'Example'",
        "Set-Content -Path 'src/*.js' -Value 'Example'",
        "Set-Content -LiteralPath 'README.md' -Value 'Example'; git status",
        "Set-Content -LiteralPath 'README.md' -Value 'Example' | Out-Null",
        "Set-Content -LiteralPath 'dist/report.json' -Value 'Example'",
        "Set-Content -LiteralPath 'fixtures/test.txt' -Value 'Example'",
        "Set-Content -LiteralPath 'README.md' -Value 'Example' -UnknownParameter",
        "Set-Content -LiteralPath 'README.md' -Value 'Example' -Value 'Other'",
        "[IO.File]::WriteAllText('README.md', (Get-Content 'other.md'))",
        "[IO.File]::WriteAllText('README.md', 'Example', [Text.Encoding]::UTF8)",
        "[IO.File]::WriteAllText('README.md', 'Example'); Write-Output 'Done'",
        "Set-Content -LiteralPath 'README.md' -Value 'unterminated",
        "$file = 'README.md'\nSet-Content -LiteralPath $file -Value 'Example'"
    ]) {
        assert.equal(await detect("pwsh", source), null, source);
    }
});

test("Non-native modules, dynamic tools, oversized source and malformed input are ignored", async () => {
    const source = "echo 'example' > README.md";

    for (const module of [
        null, {},
        { type: "write", value: source },
        { type: "exec", value: source },
        { type: "text", value: source },
        { type: "bash", value: source, dynamicTool: true },
        { type: "bash", value: "" },
        { type: "bash", value: null },
        { type: "bash", value: source + "\0" },
        { type: "bash", value: " ".repeat(MAX_SCRIPT_BYTES) + source }
    ]) {
        assert.equal(await detectNativeFileTool(module), null);
    }
});

test("Cancellation is respected and observations do not expose source arguments", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Reminder evaluation cancelled."));

    await assert.rejects(detect("bash", "echo 'text' > README.md", {
        signal: controller.signal
    }), /reminder evaluation cancelled/i);

    const result = await detect("bash", "echo 'PRIVATE_CONTENT_PROBE' > private-source.js");

    assert.ok(result);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CONTENT_PROBE|private-source/);
});