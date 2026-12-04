const test = require("node:test");
const assert = require("node:assert/strict");

const { detect: detectNative, create, DEBOUNCE_MS } = require("../ui/wrong-mode");
const detect = source => detectNative(source, "powershell");
const protocol = require("../agent/protocol");
const { projectSources } = require("../ui/highlight-projection");

const {
    START_MARKER: START,
    END_MARKER: END,
    INVALID_MARKER: INVALID,
    INVOCATION_PREFIX: PREFIX
} = protocol;

const echo = `${PREFIX}echo example`;
const exec = `${PREFIX}exec Get-Location`;
const batch = [START, echo, END].join("\n");

test("Complete Agent batches are detected", () => {
    assert.ok(detect(batch));
    assert.ok(detect([START, echo, END].join("\r\n")));
    assert.ok(detect([START, echo, END].join("\r")));
});

test("An opening or closing marker with an invocation is sufficient evidence", () => {
    assert.equal(detect(`${START}\n${echo}`).reason,
        "boundary-and-invocation");

    assert.equal(detect(`${echo}\n${END}`).reason,
        "boundary-and-invocation");
});

test("Incomplete batches without boundaries can contain multiple recognizable invocations", () => {
    assert.equal(detect(`${echo}\n${exec}`).reason, "invocations");
});

test("Paired standalone boundaries identify an empty Agent batch", () => {
    assert.equal(detect(`${START}\n${END}`).reason, "boundaries");
});

test("Invalidated batches are detected when other protocol evidence exists", () => {
    assert.equal(detect(`${START}\n${INVALID}`).reason, "invalidated-batch");
    assert.equal(detect(`${INVALID}\n${echo}`).reason, "invalidated-batch");
    assert.ok(detect(`${START}\n${INVALID}\n${echo}\n${END}`));
});

test("An isolated marker or invocation is insufficient evidence", () => {
    for (const source of [START, END, INVALID, echo, exec, PREFIX]) {
        assert.equal(detect(source), null, source);
    }
});

test("Indentation and supported structural escapes preserve detection", () => {
    assert.ok(detect([
        `  \\${START}\\`,
        `  ${echo}\\`,
        `  \\${END}\\`
    ].join("\r\n")));
});

test("Unknown tool names still provide recognizable protocol structure", () => {
    assert.ok(detect(`${START}\n${PREFIX}future-tool argument`));
});

test("Malformed invocation prefixes are not treated as tool names", () => {
    for (const suffix of ["", " ", "123", ":echo", "/echo", "echo.foo"]) {
        assert.equal(detect(`${START}\n${PREFIX}${suffix}`), null);
    }
});

test("Normal PowerShell source does not trigger a warning", () => {
    const sources = [
        "$value = 42",
        'Write-Output "Hello"',
        "Get-ChildItem | Where-Object { $_.Length -gt 100 }",
        "function agent { Write-Output 'start' }",
        "# Agent mode example"
    ];

    for (const source of sources) {
        assert.equal(detect(source), null, source);
    }
});

test("Inline strings containing Agent keywords are not protocol boundaries", () => {
    assert.equal(detect([
        `Write-Output '${START}'`,
        `Write-Output "${echo}"`,
        `Write-Output '${END}'`
    ].join("\n")), null);
});

test("Line comments containing complete protocol lines do not trigger", () => {
    assert.equal(detect([
        `# ${START}`,
        `# ${echo}`,
        `# ${END}`
    ].join("\n")), null);
});

test("PowerShell block comments containing Agent batches are ignored", () => {
    assert.equal(detect(`<#\n${batch}\n#>`), null);
});

test("PowerShell single-quoted here-strings containing Agent batches are ignored", () => {
    assert.equal(detect(`$example = @'\n${batch}\n'@`), null);
});

test("PowerShell double-quoted here-strings containing Agent batches are ignored", () => {
    assert.equal(detect(`$example = @"\n${batch}\n"@`), null);
});

test("Ordinary multiline quoted strings containing Agent batches are ignored", () => {
    assert.equal(detect(`$example = '\n${batch}\n'`), null);
    assert.equal(detect(`$example = "\n${batch}\n"`), null);
});

test("Smart PowerShell quote characters are treated as string delimiters", () => {
    assert.equal(detect(`$example = ‘\n${batch}\n’`), null);
    assert.equal(detect(`$example = “\n${batch}\n”`), null);
});

test("Doubled and escaped quotes do not accidentally terminate strings", () => {
    assert.equal(detect(`$example = 'It''s a test\n${batch}\n'`), null);

    assert.equal(detect(
        '$example = "Escaped `' + '" quote\n' + batch + '\n"'
    ), null);
});

test("A quoted example followed by actual protocol structure is detected", () => {
    assert.ok(detect(`$example = @'\n${batch}\n'@\n${batch}`));
});

test("A block comment followed by actual protocol structure is detected", () => {
    assert.ok(detect(`<#\n${batch}\n#>\n${batch}`));
});

test("Agent structure is recognized across all effective input regions", () => {
    const parts = {
        prefix: START,
        raw: echo,
        suffix: END
    };

    assert.ok(detect(projectSources(parts).source));
});

test("PowerShell quoting context also extends across independent input regions", () => {
    const parts = {
        prefix: "$example = @'",
        raw: batch,
        suffix: "'@"
    };

    assert.equal(detect(projectSources(parts).source), null);
});

test("Large ordinary PowerShell documents are accepted without parsing", () => {
    assert.equal(detect("Write-Output 'Example'\r\n".repeat(50000)), null);
});

test("Protocol evidence can occur after a large ordinary Shell prefix", () => {
    const source = "Write-Output 'Example'\r\n".repeat(20000) + batch;

    assert.ok(detect(source));
});

test("Empty and unsupported input values do not produce warnings", () => {
    for (const source of ["", " \r\n ", null, undefined, 123, {}]) {
        assert.equal(detect(source), null);
    }
});

function controllerFixture() {
    let snapshot = { mode: "shell", source: "" };
    let nextId = 0;

    const jobs = new Map();
    const rendered = [];

    const controller = create({
        language: "powershell",
        getSnapshot: () => snapshot,
        render: value => rendered.push(value),
        schedule(callback, delay) {
            assert.equal(delay, DEBOUNCE_MS);

            const id = ++nextId;

            jobs.set(id, callback);

            return id;
        },
        cancel(id) {
            jobs.delete(id);
        }
    });

    function change(mode, source) {
        snapshot = { mode, source };
        controller.refresh();
    }

    function flush() {
        for (const [id, callback] of Array.from(jobs)) {
            jobs.delete(id);
            callback();
        }
    }

    return {
        controller, jobs, rendered, change, flush,
        result: () => rendered.at(-1),
        replaceSnapshot: value => { snapshot = value; }
    };
}

test("Detection is debounced rather than performed immediately on each edit", () => {
    const f = controllerFixture();

    f.change("shell", START);
    f.change("shell", `${START}\n${echo}`);
    f.change("shell", batch);

    assert.equal(f.jobs.size, 1);
    assert.equal(f.result(), null);

    f.flush();

    assert.ok(f.result());
});

test("Switching to Agent mode immediately removes the Shell warning", () => {
    const f = controllerFixture();

    f.change("shell", batch);
    f.flush();

    assert.ok(f.result());

    f.change("agent", batch);

    assert.equal(f.result(), null);
    assert.equal(f.jobs.size, 0);
});

test("Switching back to Shell reevaluates its restored source", () => {
    const f = controllerFixture();

    f.change("shell", batch);
    f.flush();

    f.change("agent", "Different source");
    f.change("shell", batch);

    assert.equal(f.result(), null);

    f.flush();

    assert.ok(f.result());
});

test("Replacing or clearing input removes stale warnings immediately", () => {
    const f = controllerFixture();

    f.change("shell", batch);
    f.flush();

    assert.ok(f.result());

    f.change("shell", "Get-Location");

    assert.equal(f.result(), null);

    f.flush();

    assert.equal(f.result(), null);

    f.change("shell", "");

    assert.equal(f.result(), null);
    assert.equal(f.jobs.size, 0);
});

test("Identical refresh requests do not repeatedly restart detection", () => {
    const f = controllerFixture();

    f.change("shell", batch);

    const scheduled = Array.from(f.jobs.keys());

    f.change("shell", batch);

    assert.deepEqual(Array.from(f.jobs.keys()), scheduled);

    f.flush();

    const count = f.rendered.length;

    f.change("shell", batch);

    assert.equal(f.rendered.length, count);
    assert.equal(f.jobs.size, 0);
});

test("A stale scheduled callback cannot restore an obsolete warning", () => {
    const f = controllerFixture();

    f.change("shell", batch);

    const stale = Array.from(f.jobs.values())[0];

    f.change("agent", batch);

    stale();

    assert.equal(f.result(), null);
});

test("Programmatic source changes are rechecked before publishing results", () => {
    const f = controllerFixture();

    f.change("shell", batch);

    f.replaceSnapshot({ mode: "shell", source: "Get-Location" });

    f.flush();
    f.flush();

    assert.equal(f.result(), null);
});

test("Disposal cancels pending detection and prevents further publication", () => {
    const f = controllerFixture();

    f.change("shell", batch);

    const stale = Array.from(f.jobs.values())[0];
    const count = f.rendered.length;

    f.controller.dispose();

    assert.equal(f.jobs.size, 0);

    stale();

    f.change("shell", `${batch}\n${exec}`);

    assert.equal(f.rendered.length, count);
});