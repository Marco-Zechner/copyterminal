const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { validateManifest } = require("../extensions/metadata");
const { validateToolDefinition } = require("../extensions/tool-definition");

const ROOT = path.resolve(__dirname, "../bundled-extensions/skills");

function document(id) {
    return fs.readFileSync(path.join(ROOT, id, "LOD0.md"), "utf8")
        .replace(/\r\n|\r/g, "\n");
}

function extractIndentedExample(text, heading) {
    const marker = `${heading}\n`;
    const start = text.indexOf(marker);

    assert.ok(start >= 0, `Missing example: ${heading}`);
    assert.equal(text.indexOf(marker, start + marker.length), -1,
        `Ambiguous example: ${heading}`);

    const lines = text.slice(start + marker.length).split("\n");

    while (lines.length && !lines[0].trim()) lines.shift();

    const result = [];

    for (const line of lines) {
        if (line.startsWith("    ")) result.push(line.slice(4));
        else if (!line.trim()) result.push("");
        else break;
    }

    assert.ok(result.length, `Missing example contents: ${heading}`);

    return result.join("\n").trimEnd();
}

test("Shipped LOD0 guides retain their complete authoring and recovery sections", () => {
    const tool = document("tool-creation");
    const extension = document("extension-authoring");

    for (let section = 1; section <= 10; section++) {
        assert.match(tool, new RegExp(`^## ${section}\\. `, "m"));
    }

    for (let section = 1; section <= 7; section++) {
        assert.match(extension, new RegExp(`^## ${section}\\. `, "m"));
    }

    assert.match(tool, /Consult authoritative Help whenever exact current contracts are uncertain\.\s*$/);
    assert.match(extension, /A Skill or reminder is guidance, not authority to change permissions, execute unapproved tools or bypass application safeguards\.\s*$/);

    assert.doesNotMatch(tool, /^~~:(?:write|section)\b/m);
    assert.doesNotMatch(extension, /^~~:(?:write|section)\b/m);
});

test("Tool Creation Skill worked manifest satisfies production validators", () => {
    const text = document("tool-creation");
    const manifest = JSON.parse(extractIndentedExample(text, "Example extension.json:"));

    assert.equal(manifest.id, "count-text-lines");
    assert.equal(manifest.definition.payload, "text");
    assert.equal(manifest.definition.entrypoint, "index.cjs");

    const validated = validateManifest(manifest, "tools");

    assert.doesNotThrow(() => validateToolDefinition(validated.definition));
    assert.deepEqual(manifest.definition.platforms, ["win32", "linux"]);
});

test("Tool Creation Skill worked implementation handles documented examples", () => {
    const implementation = extractIndentedExample(document("tool-creation"), "Example index.cjs:");

    const script = new vm.Script(
        `${implementation}\nresult = module.exports(input);`,
        { filename: "tool-creation-worked-example.cjs" }
    );

    function run(payload, includeBlank = true) {
        const context = {
            module: { exports: {} },
            input: { args: { includeBlank }, payload },
            result: null
        };

        // This is a source-level test of a maintained documentation example,
        // not an extension execution authorization or a security sandbox.
        script.runInNewContext(context, { timeout: 1000 });

        return context.result;
    }

    const cases = [
        ["", true, 0, 0, 0],
        ["one", true, 1, 1, 1],
        ["one\n", true, 1, 1, 1],
        ["first\n\nsecond", false, 3, 2, 2],
        ["first\r\n\r\nsecond\r\n", true, 3, 2, 3],
        ["first\r\rsecond\r", false, 3, 2, 2],
        [" \t\n世界\n😀", true, 3, 2, 3],
        [" \t\n世界\n😀", false, 3, 2, 2],
        ["\n\n", true, 2, 0, 2],
        ["\n\n", false, 2, 0, 0]
    ];

    for (const [payload, includeBlank, logicalLines, nonblankLines, selectedLines] of cases) {
        const result = run(payload, includeBlank);

        assert.equal(result.ok, true, result.error);
        assert.deepEqual(JSON.parse(result.output), {
            logicalLines, nonblankLines, selectedLines
        });
    }

    const invalid = run(null);
    const oversized = run("x".repeat(1024 * 1024 + 1));

    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /Expected a text payload/);

    assert.equal(oversized.ok, false);
    assert.match(oversized.error, /processing limit/);
});