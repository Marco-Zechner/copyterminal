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
            input: parsed.cleanedInput,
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

test("all thirteen tools execute through the invocation protocol", {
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
        '~~:patch path="fixture.txt"',
        fence + "diff",
        "@@ -3 +3 @@",
        "-last",
        "+patched",
        fence,
        '~~:tree path="."',
        '~~:search path="." query="updated"',
        '~~:section title="External processes"',
        "~~:git init -q",
        "~~:pwsh",
        fence + "powershell",
        "Write-Output 'PROTOCOL-POWERSHELL-OK'",
        fence,
        "~~:exec Write-Output 'PROTOCOL-EXEC-OK'",
        '~~:help tool="help"',
        "~~:echo PROTOCOL-ECHO-OK",
        '~~:delete path="fixture.txt" has-lines=3'
    ]);

    const result = await execute(source, cwd);

    assert.equal(result.exit.code, 0, result.output);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-start").map(event => event.title),
        ["write", "read", "replace", "overwrite-lines", "patch", "tree", "search", "git", "pwsh", "exec", "help", "echo", "delete"]
    );

    const endings = result.events.filter(event => event.event === "tool-end");

    assert.equal(endings.length, 13);
    assert.ok(endings.every(event => event.status === "done"));

    for (const name of ["write", "read", "replace", "overwrite-lines", "patch", "tree", "search", "git", "pwsh", "exec", "help", "echo", "delete"]) {
        assert.ok(result.output.includes(INVOCATION_PREFIX + name), `Missing log entry for ${name}`);
    }

    assert.match(result.output, /PROTOCOL-POWERSHELL-OK/);
    assert.match(result.output, /PROTOCOL-EXEC-OK/);
    assert.match(result.output, /# help - Tool documentation/);
    assert.match(result.output, /PROTOCOL-ECHO-OK/);
    assert.match(result.output, /Patch applied: 1 hunks, 1 lines added, 1 lines removed/);
    assert.match(result.output, /Tool calls requested: 13/);
    assert.match(result.output, /Tool calls started: 13/);
    assert.match(result.output, /Tool calls returned: 13/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 0/);

    assert.equal(fs.existsSync(path.join(cwd, "fixture.txt")), false);
    assert.equal(fs.existsSync(path.join(cwd, ".git")), true);
});

test("patch requires a fenced payload and preserves literal diff records", () => {
    const payload = [
        "@@ -1 +1,3 @@",
        "-old",
        "+@agent-end",
        "+~~:echo literal",
        "+```"
    ];

    for (const eol of ["\n", "\r\n", "\r"]) {
        const longFence = fence + "`";

        const source = [
            START_MARKER,
            '~~:patch path="file.txt" dryRun=true',
            longFence + "diff",
            ...payload,
            longFence,
            END_MARKER
        ].join(eol);

        const result = agent.parse(source);

        assert.equal(result.ok, true, result.error);

        const module = result.modules.find(item => item.type === "patch");

        assert.equal(module.validCodeBlock, true);
        assert.equal(module.value, payload.join(eol));
        assert.equal(module.args.dryRun, "true");
        assert.equal(result.modules.filter(item => item.type === "patch").length, 1);
        assert.equal(result.modules.filter(item => item.type === "echo").length, 0);
    }

    for (const source of [
        wrap(['~~:patch path="file.txt"']),
        wrap(['~~:patch path="file.txt"', fence, "@@ -1 +1 @@"]),
        wrap(['~~:patch path="file.txt" dryRun=true dryRun=false', fence, "content", fence])
    ]) {
        assert.equal(agent.parse(source).ok, false, source);
    }
});

test("patch participates in section error policies without partially modifying files", async t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "target.txt");
    const original = "first\nsecond\nthird\n";

    fs.writeFileSync(file, original);

    const result = await execute(wrap([
        '~~:section title="Invalid patch" error=skip-section',
        '~~:patch path="target.txt"',
        fence + "diff",
        "@@ -1 +1 @@",
        "-first",
        "+changed",
        "@@ -3 +3 @@",
        "-incorrect",
        "+changed",
        fence,
        "~~:echo MUST_BE_SKIPPED",
        '~~:section title="Recovery"',
        '~~:read path="target.txt"',
        "~~:echo RECOVERY_COMPLETE"
    ]), cwd);

    assert.equal(result.exit.code, 1);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.match(result.output, /Removal mismatch at original file line 3/);
    assert.doesNotMatch(result.output, /MUST_BE_SKIPPED/);
    assert.match(result.output, /RECOVERY_COMPLETE/);

    assert.deepEqual(
        result.events.filter(event => event.event === "tool-end").map(event => event.status),
        ["failed", "skipped", "done", "done"]
    );
});

test("patch dry runs and applications preserve structural metadata under output limits", async t => {
    const cwd = fixture(t);
    const file = path.join(cwd, "target.txt");
    const original = "first\nold\nlast\n";

    fs.writeFileSync(file, original);

    const parsed = agent.parse(wrap([
        '~~:section maxLineLength=1',
        '~~:patch path="target.txt" dryRun=true',
        fence + "diff",
        "@@ -2 +2 @@",
        "-old",
        "+updated",
        fence,
        '~~:section maxOutputChars=0',
        '~~:patch path="target.txt"',
        fence + "diff",
        "@@ -2 +2 @@",
        "-old",
        "+updated",
        fence
    ]));

    assert.equal(parsed.ok, true, parsed.error);

    const frames = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: parsed.cleanedInput,
            cwd,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.code, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "first\nupdated\nlast\n");

    const processed = frames.map(frame => frame.processedText ?? "").join("");
    const raw = frames.filter(frame => frame.stream !== "diagnostic" && !frame.event)
        .map(frame => frame.text).join("");

    assert.match(processed, /Current SHA-256: [a-f0-9]{64}/);
    assert.match(processed, /Proposed SHA-256: [a-f0-9]{64}/);
    assert.match(processed, /Dry run: 1 hunks/);
    assert.doesNotMatch(processed, /Patch applied:/);
    assert.match(raw, /Patch applied: 1 hunks/);

    const endings = frames.filter(frame => frame.event === "section-end");

    assert.equal(endings.length, 2);
    assert.equal(endings[0].outputStats.truncatedLines, 0);
    assert.equal(endings[1].outputStats.emittedChars, 0);
    assert.ok(endings[1].outputStats.omittedChars > 0);

    assert.deepEqual(
        frames.filter(frame => frame.event === "tool-end").map(frame => frame.status),
        ["done", "done"]
    );
});