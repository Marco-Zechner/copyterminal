const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const { START_MARKER, END_MARKER, INVOCATION_PREFIX } = require("../agent/protocol");

const fence = "`".repeat(3);

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-protocol-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function wrap(lines) {
    return [START_MARKER, ...lines, END_MARKER].join("\n");
}

async function execute(source, cwd) {
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const output = [];
    const events = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: parsed.modules,
            cwd,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else if (metadata?.stream !== "diagnostic") output.push(text);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    return { exit, output: output.join(""), events };
}

test("sections are native directives and not counted as tool executions", async t => {
    const cwd = fixture(t);

    const result = await execute(wrap([
        "~~:section",
        "~~:echo first",
        '~~:section title="Second section"',
        "~~:echo second"
    ]), cwd);

    assert.equal(result.exit.code, 0);

    const sections = result.events.filter(event => event.event === "section-start");
    const endings = result.events.filter(event => event.event === "section-end");
    const tools = result.events.filter(event => event.event === "tool-start");

    assert.deepEqual(sections.map(event => event.title), ["", "Second section"]);
    assert.deepEqual(endings.map(event => event.status), ["done", "done"]);

    assert.equal(tools.length, 2);
    assert.equal(tools[0].sectionId, sections[0].sectionId);
    assert.equal(tools[1].sectionId, sections[1].sectionId);

    assert.match(result.output, /Tool calls requested: 2/);
    assert.match(result.output, /Tool calls started: 2/);
    assert.match(result.output, /Tool calls returned: 2/);
    assert.match(result.output, /Available directives: section/);

    const available = result.output.match(/^Available tools: (.*)$/m)[1];

    assert.ok(!available.split(", ").includes("section"));
    assert.match(result.output, /~~:echo first/);
    assert.match(result.output, /~~:echo second/);
});

test("unsupported section arguments fail before any tools execute", () => {
    const source = wrap([
        "~~:echo must-not-run",
        "~~:section unsupportedSetting=1000"
    ]);

    const result = agent.parse(source);

    assert.equal(result.ok, false);
    assert.match(result.error, /Unsupported section argument/);
    assert.equal(result.line, 3);

    const legacy = agent.parse(wrap([":SECTION title=old"]));

    assert.equal(legacy.ok, false);
    assert.match(legacy.error, /Legacy invocation/);
});

test("all ten existing tools execute through the new invocation protocol", {
    skip: process.platform !== "win32",
    timeout: 30000
}, async t => {
    const cwd = fixture(t);

    const source = wrap([
        '~~:section title="File operations"',
        '~~:write path="fixture.txt"',
        fence,
        "first",
        "second",
        "third",
        fence,
        '~~:read path="fixture.txt"',
        '~~:replace path="fixture.txt" count=0 expected=1',
        fence,
        "second",
        fence,
        fence,
        "updated",
        fence,
        '~~:overwrite-lines path="fixture.txt" start=2 endExclude=3 expectedRange=true',
        fence,
        "third",
        fence,
        fence,
        "last",
        fence,
        '~~:tree path="."',
        '~~:search path="." query="updated"',
        '~~:section title="External processes"',
        "~~:git init -q",
        "~~:pwsh",
        fence + "powershell",
        "Write-Output 'PROTOCOL-POWERSHELL-OK'",
        fence,
        "~~:echo PROTOCOL-ECHO-OK",
        '~~:delete path="fixture.txt" has-lines=3'
    ]);

    const result = await execute(source, cwd);

    assert.equal(result.exit.code, 0, result.output);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-start").map(event => event.title),
        ["write", "read", "replace", "overwrite-lines", "tree", "search", "git", "pwsh", "echo", "delete"]
    );

    const endings = result.events.filter(event => event.event === "tool-end");

    assert.equal(endings.length, 10);
    assert.ok(endings.every(event => event.status === "done"));

    for (const name of ["write", "read", "replace", "overwrite-lines", "tree", "search", "git", "pwsh", "echo", "delete"]) {
        assert.ok(result.output.includes(INVOCATION_PREFIX + name), `Missing log entry for ${name}`);
    }

    assert.match(result.output, /PROTOCOL-POWERSHELL-OK/);
    assert.match(result.output, /PROTOCOL-ECHO-OK/);
    assert.match(result.output, /Tool calls requested: 10/);
    assert.match(result.output, /Tool calls started: 10/);
    assert.match(result.output, /Tool calls returned: 10/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 0/);

    assert.equal(fs.existsSync(path.join(cwd, "fixture.txt")), false);
    assert.equal(fs.existsSync(path.join(cwd, ".git")), true);
});