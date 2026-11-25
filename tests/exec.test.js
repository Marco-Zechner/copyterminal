const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const exec = require("../agent/tools/exec");
const { applyChanges } = require("../ui/agent-source");

function wrap(lines, eol = "\n") {
    return ["@agent-start", ...lines, "@agent-end"].join(eol);
}

function parseExec(source) {
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const module = parsed.modules.find(item => item.type === "exec");

    assert.ok(module);
    assert.deepEqual(module.args, {});

    return module;
}

test("Exec preserves raw PowerShell expressions, pipelines and quotes", () => {
    const commands = [
        '$value = "a=b"; Write-Output $value',
        "Get-ChildItem -Force | Select-Object Name, Length",
        'Write-Output "path=C:\\folder\\file.txt"',
        'Write-Output "a `"quoted`" value"',
        "Write-Output 'unmatched=argument'",
        "Write-Output 'hello'  \t",
        "Write-Output C:\\folder\\"
    ];

    for (const command of commands) {
        const source = wrap(["~~:exec " + command]);
        const module = parseExec(source);

        assert.equal(module.value, command);
        assert.equal(source.slice(module.sourceStart, module.sourceEnd), "~~:exec " + command);
    }
});

test("Exec supports structural whitespace, escaped headers and physical line endings", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const command = '$value = "hello"; Write-Output $value  ';
        const source = wrap([" \t\\~~:EXEC\t " + command], eol);

        assert.equal(parseExec(source).value, command);
    }
});

test("Exec rejects missing and whitespace-only commands before execution", () => {
    for (const header of ["~~:exec", "~~:exec ", "~~:exec\t  "]) {
        const source = wrap(["~~:echo first", header]);
        const result = agent.parse(source);

        assert.equal(result.ok, false);
        assert.match(result.error, /Exec requires a PowerShell command/);
        assert.equal(result.line, 3);
        assert.equal(result.cleanedInput, source);
        assert.equal(result.modules, undefined);
    }
});

test("Exec consumes exactly one physical line and never consumes a following fence", () => {
    const fence = String.fromCharCode(96).repeat(3);
    const source = wrap([
        "~~:exec Write-Output 'first'",
        fence,
        "Write-Output 'literal'",
        fence,
        "~~:echo second"
    ]);

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.modules.find(item => item.type === "exec").value, "Write-Output 'first'");
    assert.equal(parsed.modules.filter(item => item.type === "exec").length, 1);
    assert.ok(parsed.modules.some(item => item.type === "unknown" && item.value.includes("literal")));
    assert.ok(parsed.modules.some(item => item.type === "echo" && item.value === "second"));
});

test("Exec preserves escaped-line transport and literal trailing backslashes", () => {
    const command = "Write-Output C:\\folder\\";
    const source = wrap(["~~:exec " + command], "\r\n")
        .split("\r\n").map(line => line + "\\").join("\r\n");

    const module = parseExec(source);

    assert.equal(module.transportEscaped, true);
    assert.equal(module.value, command);
});

test("edited Exec commands retain surrounding invocation formatting and transport", () => {
    for (const escaped of [false, true]) {
        const header = " \t\\~~:EXEC\t  ";
        const old = "Write-Output 'original'  ";
        const value = '$value = "updated"; Write-Output $value';

        const encode = text => escaped
            ? text.split("\r\n").map(line => line + "\\").join("\r\n")
            : text;

        const source = encode(wrap([header + old, "~~:echo unchanged"], "\r\n"));
        const original = parseExec(source);

        const parts = applyChanges(
            { prefix: "", raw: source, suffix: "" },
            [{ original, updated: { ...original, value } }]
        );

        assert.equal(parts.raw, encode(wrap([header + value, "~~:echo unchanged"], "\r\n")));
        assert.equal(parseExec(parts.raw).value, value);
    }
});

test("multiline rendered Exec edits cannot become executable source", () => {
    const source = wrap(["~~:exec Write-Output 'original'"]);
    const original = parseExec(source);

    for (const eol of ["\n", "\r\n", "\r"]) {
        assert.throws(() => applyChanges(
            { prefix: "", raw: source, suffix: "" },
            [{
                original,
                updated: { ...original, value: "Write-Output first" + eol + "Write-Output second" }
            }]
        ), /exec must stay on one line/i);
    }
});

test("Exec rejects invalid direct arguments without starting a process", () => {
    for (const command of [undefined, null, "", " \t", "first\nsecond", "first\rsecond", "first\r\nsecond"]) {
        const context = {
            get signal() {
                assert.fail("Invalid command reached process infrastructure");
            },
            onOutput: () => assert.fail("Invalid command started a process")
        };

        const result = exec.run(command, context);

        assert.equal(result instanceof Promise, false);
        assert.equal(result.ok, false);
        assert.match(result.error, /Exec requires/);
    }
});