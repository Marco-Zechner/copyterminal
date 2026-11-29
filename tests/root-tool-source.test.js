const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const { START_MARKER, END_MARKER } = require("../agent/protocol");
const { applyChanges, projectModuleRanges } = require("../ui/agent-source");
const { projectSources } = require("../ui/highlight-projection");

function fixture(command, { eol = "\n", escaped = false } = {}) {
    const lines = [
        START_MARKER,
        "~~:echo BEFORE",
        command,
        "~~:echo AFTER",
        END_MARKER
    ];

    const source = lines.map(line => escaped ? line + "\\" : line).join(eol);
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const original = parsed.modules.find(module =>
        ["verify-root", "switch-root", "allowed-roots"].includes(module.type));

    assert.ok(original, "Missing parsed root module");

    const parts = { prefix: "", raw: source, suffix: "" };

    function edit(directory) {
        const updated = {
            ...original,
            args: { path: directory },
            value: `"${directory}"`
        };

        const changes = [{ original, updated }];

        return {
            updated, changes,
            parts: applyChanges(parts, changes)
        };
    }

    return { source, original, parsed, parts, edit };
}

test("Edited verify-root paths retain positional syntax and surrounding source", () => {
    const before = "C:\\DevProjects\\Original";
    const after = "D:\\Other Projects\\New root ü";

    const command = `  ~~:VERIFY-ROOT   "${before}"  `;
    const f = fixture(command);

    const edited = f.edit(after);

    assert.equal(edited.parts.raw, f.source.replace(`"${before}"`, `"${after}"`));

    const parsed = agent.parse(edited.parts.raw);

    assert.equal(parsed.ok, true, parsed.error);
    assert.deepEqual(parsed.modules.find(module => module.type === "verify-root").args, {
        path: after
    });
});

test("Edited switch-root paths preserve UNC prefixes and trailing backslashes", () => {
    const destinations = [
        "\\\\server\\share\\directory",
        "\\\\server\\share\\directory\\",
        "C:\\DevProjects\\project\\",
        "C:/DevProjects/Project with spaces/"
    ];

    for (const directory of destinations) {
        const f = fixture('~~:switch-root "C:\\Original"');
        const edited = f.edit(directory);

        assert.equal(edited.parts.raw, f.source.replace('"C:\\Original"', `"${directory}"`));

        const parsed = agent.parse(edited.parts.raw);

        assert.equal(parsed.ok, true, parsed.error);
        assert.equal(parsed.modules.find(module => module.type === "switch-root").args.path,
            directory);
    }
});

test("Root path edits preserve physical line endings and escaped transport", () => {
    const before = "C:\\Original";
    const after = "\\\\server\\share\\new directory\\";

    for (const eol of ["\n", "\r\n", "\r"]) {
        for (const escaped of [false, true]) {
            const f = fixture(`  ~~:switch-root "${before}"  `, { eol, escaped });
            const edited = f.edit(after);

            assert.equal(edited.parts.raw, f.source.replace(`"${before}"`, `"${after}"`));

            const parsed = agent.parse(edited.parts.raw);

            assert.equal(parsed.ok, true, parsed.error);

            const module = parsed.modules.find(module => module.type === "switch-root");

            assert.equal(module.args.path, after);
            assert.equal(module.transportEscaped, escaped);
        }
    }
});

test("Unchanged root modules preserve their exact original source", () => {
    for (const command of [
        '  ~~:VERIFY-ROOT  "C:\\Original"  ',
        '  ~~:SWITCH-ROOT  "C:\\Original\\"  ',
        "  ~~:ALLOWED-ROOTS  "
    ]) {
        const f = fixture(command);

        assert.deepEqual(applyChanges(f.parts, [{
            original: f.original,
            updated: { ...f.original, args: { ...f.original.args } }
        }]), f.parts);
    }
});

test("Invalid rendered root arguments cannot introduce additional invocations", () => {
    const f = fixture('~~:switch-root "C:\\Original"');

    for (const invalid of [
        "", " ", null, 'C:\\invalid"directory',
        "C:\\directory\n~~:echo INJECTED",
        "C:\\directory\r~~:echo INJECTED",
        "C:\\invalid\0directory"
    ]) {
        assert.throws(() => f.edit(invalid), /requires one non-empty directory path/);
    }

    assert.equal(f.parts.raw, f.source);
});

test("Rendered allowed-roots modules cannot acquire mutation arguments", () => {
    const f = fixture("~~:allowed-roots");

    assert.throws(() => applyChanges(f.parts, [{
        original: f.original,
        updated: { ...f.original, args: { grant: "C:\\Other" } }
    }]), /accepts no arguments/);
});

test("Edited root paths project correct source ranges for every module", () => {
    const f = fixture('~~:switch-root "C:\\A"', { eol: "\r\n" });
    const destination = "D:\\A much longer directory name\\";
    const edited = f.edit(destination);
    const effectiveSource = projectSources(edited.parts).source;

    const ranges = projectModuleRanges(f.parts, f.parsed.modules,
        edited.changes, effectiveSource);

    assert.ok(ranges);

    const reparsed = agent.parse(effectiveSource);

    assert.equal(reparsed.ok, true, reparsed.error);
    assert.equal(ranges.length, reparsed.modules.length);

    for (let index = 0; index < ranges.length; index++) {
        const expected = reparsed.modules[index];
        const actual = ranges[index];

        assert.equal(actual.type, expected.type);
        assert.equal(actual.start, expected.sourceStart);
        assert.equal(actual.end, expected.sourceEnd);
    }
});

test("Root path edits work when the Agent batch spans separate editor regions", () => {
    const parts = {
        prefix: START_MARKER,
        raw: '~~:switch-root "C:\\Original"',
        suffix: END_MARKER
    };

    const source = projectSources(parts).source;
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const original = parsed.modules.find(module => module.type === "switch-root");
    const directory = "\\\\server\\share\\folder\\";

    const updated = applyChanges(parts, [{
        original,
        updated: { ...original, args: { path: directory }, value: `"${directory}"` }
    }]);

    assert.deepEqual(updated, {
        prefix: parts.prefix,
        raw: `~~:switch-root "${directory}"`,
        suffix: parts.suffix
    });

    assert.equal(agent.parse(projectSources(updated).source).ok, true);
});