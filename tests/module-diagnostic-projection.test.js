const test = require("node:test");
const assert = require("node:assert/strict");

const { parse } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");
const { diagnoseAgent } = require("../agent/diagnostics");

const { projectSources } = require("../ui/highlight-projection");
const { applyChanges, projectModuleRanges } = require("../ui/agent-source");
const { projectModuleDiagnostics } = require("../ui/diagnostic-projection");

const tools = new Set(toolNames);

function fixture(raw) {
    const parts = {
        prefix: "@agent-start",
        raw,
        suffix: "@agent-end"
    };

    const { source } = projectSources(parts);
    const parsed = parse(source, tools);

    assert.equal(parsed.ok, true, parsed.error);

    return { parts, source, modules: parsed.modules };
}

function effective(f, changes = []) {
    const parts = applyChanges(f.parts, changes);
    const { source } = projectSources(parts);
    const ranges = projectModuleRanges(f.parts, f.modules, changes, source);

    assert.ok(ranges);

    return { source, ranges };
}

test("Unchanged module ranges retain exact parser identities", () => {
    const f = fixture("~~:echo first\r\nUnknown content.\n~~:exec Write-Output last");
    const { source, ranges } = effective(f);

    assert.equal(source, f.source);

    for (const range of ranges) {
        const original = f.modules[range.index];

        assert.equal(range.type, original.type);
        assert.equal(range.start, original.sourceStart);
        assert.equal(range.end, original.sourceEnd);
    }
});

test("An earlier rendered edit shifts every subsequent module range", () => {
    const f = fixture("~~:echo first\r\nUnknown content.\r\n~~:exec Write-Output last");
    const echo = f.modules.find(module => module.type === "echo");

    const changes = [{
        original: echo,
        updated: { ...echo, value: "A substantially longer first message" }
    }];

    const { source, ranges } = effective(f, changes);
    const unknown = ranges.find(range => range.type === "unknown");

    assert.equal(source.slice(unknown.start, unknown.end), "Unknown content.\r\n");

    const result = diagnoseAgent(source);
    const projected = projectModuleDiagnostics(ranges, result.diagnostics);

    assert.equal(projected.size, 1);
    assert.equal(projected.get(unknown.index)[0].severity, "warning");
    assert.equal(f.parts.raw, "~~:echo first\r\nUnknown content.\r\n~~:exec Write-Output last");
});

test("Invalid rendered syntax can map to its original module without a successful reparse", () => {
    const f = fixture("~~:echo first\n~~:exec Write-Output last");
    const exec = f.modules.find(module => module.type === "exec");

    const { source, ranges } = effective(f, [{
        original: exec,
        updated: { ...exec, value: "" }
    }]);

    assert.equal(parse(source, tools).ok, false);

    const result = diagnoseAgent(source);
    const projected = projectModuleDiagnostics(ranges, result.diagnostics);
    const range = ranges.find(item => item.type === "exec");

    assert.equal(projected.size, 1);
    assert.equal(projected.get(range.index)[0].severity, "error");
    assert.match(projected.get(range.index)[0].message, /Exec requires/);
});

test("Multiple rendered edits preserve gaps and effective module identities", () => {
    const f = fixture("~~:echo first\n\n~~:echo second\r\n\r\n~~:echo third");
    const echoes = f.modules.filter(module => module.type === "echo");

    const changes = [
        { original: echoes[0], updated: { ...echoes[0], value: "x" } },
        { original: echoes[2], updated: { ...echoes[2], value: "Longer third message" } }
    ];

    const { source, ranges } = effective(f, changes);
    const actual = ranges.filter(range => range.type === "echo")
        .map(range => source.slice(range.start, range.end));

    assert.deepEqual(actual, [
        "~~:echo x",
        "~~:echo second",
        "~~:echo Longer third message"
    ]);

    assert.equal(source, "@agent-start\n~~:echo x\n\n~~:echo second\r\n\r\n~~:echo Longer third message\n@agent-end");
});

test("A mismatched effective source cannot produce a guessed module map", () => {
    const f = fixture("~~:echo example");

    assert.equal(projectModuleRanges(f.parts, f.modules, [], "Different source"), null);
    assert.equal(projectModuleRanges(f.parts, [null], [], f.source), null);
});

test("Diagnostic ranges spanning multiple modules identify every overlapping module", () => {
    const ranges = [
        { index: 0, start: 0, end: 4 },
        { index: 1, start: 5, end: 10 },
        { index: 2, start: 12, end: 17 }
    ];

    const diagnostic = {
        start: 3, end: 14, severity: "error", message: "Spanning range"
    };

    const result = projectModuleDiagnostics(ranges, [diagnostic]);

    assert.deepEqual([...result.keys()], [0, 1, 2]);
    assert.deepEqual(result.get(1), [diagnostic]);
});

test("Zero-length module diagnostics attach to containing or preceding modules", () => {
    const ranges = [
        { index: 0, start: 0, end: 4 },
        { index: 1, start: 6, end: 10 }
    ];

    const point = offset => ({
        start: offset, end: offset, severity: "error", message: "Missing token"
    });

    assert.deepEqual([...projectModuleDiagnostics(ranges, [point(4)]).keys()], [0]);
    assert.deepEqual([...projectModuleDiagnostics(ranges, [point(6)]).keys()], [1]);
    assert.deepEqual([...projectModuleDiagnostics(ranges, [point(10)]).keys()], [1]);
    assert.equal(projectModuleDiagnostics(null, [point(0)]).size, 0);
});