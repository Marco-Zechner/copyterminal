const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createStarterFiles } = require("../extensions/tool-authoring");
const { buildCombinedToolCatalog } = require("../extensions/tool-catalog");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { buildExtensionCatalog } = require("../extensions/catalog");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-combined-tools-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const settings = config.load();

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function skill(id, relativePath = id) {
        const directory = path.join(settings.roots.skills, relativePath);

        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));

        fs.writeFileSync(path.join(directory, "LOD2.md"), "Compact skill description.");
        fs.writeFileSync(path.join(directory, "LOD1.md"), "Intermediate skill instructions.");
        fs.writeFileSync(path.join(directory, "LOD0.md"), "Complete skill instructions.");

        return directory;
    }

    function tool(id, relativePath = id, container = settings.roots.tools) {
        const directory = path.join(container, relativePath);

        fs.mkdirSync(directory, { recursive: true });

        // Use the real starter generator for the normal executable contract.
        const files = createStarterFiles(id === "echo" ? "reserved-fixture" : id);

        for (const file of files) {
            const target = path.join(directory, file.name);

            if (file.name === "extension.json") {
                const manifest = JSON.parse(file.content);
                manifest.id = id;
                fs.writeFileSync(target, JSON.stringify(manifest));
            } else {
                fs.writeFileSync(target, file.content);
            }
        }

        // If discovery accidentally executes an implementation, the test
        // will fail rather than simply accept its output.
        fs.writeFileSync(path.join(directory, "index.cjs"),
            'throw new Error("DISCOVERY_MUST_NOT_EXECUTE");\n');

        return directory;
    }

    function associated(owner, id, relativePath = id) {
        return tool(id, relativePath, path.join(owner, "tools"));
    }

    function catalog(options = {}) {
        return buildCombinedToolCatalog(config.load(), options);
    }

    return { root, config, settings, skill, tool, associated, catalog };
}

function find(catalog, id) {
    const matches = catalog.entries.filter(entry => entry.manifest?.id === id);

    assert.equal(matches.length, 1, `Expected one candidate for ${id}.`);

    return matches[0];
}

test("Missing Tools and Skills roots produce an empty complete combined catalog", async t => {
    const f = fixture(t);
    const result = await f.catalog();

    assert.equal(result.kind, "tools");
    assert.equal(result.status, "missing");
    assert.equal(result.complete, true);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.roots, {
        tools: f.settings.roots.tools,
        skills: f.settings.roots.skills
    });
    assert.equal(fs.existsSync(f.settings.roots.tools), false);
    assert.equal(fs.existsSync(f.settings.roots.skills), false);
});

test("Existing standalone tools retain their identity and receive canonical installation provenance", async t => {
    const f = fixture(t);
    const directory = f.tool("standalone", "group/standalone");

    const result = await f.catalog();
    const entry = find(result, "standalone");

    assert.equal(result.complete, true);
    assert.equal(result.status, "ready");
    assert.equal(entry.status, "metadata-ready");
    assert.equal(entry.identity, "tools:standalone");
    assert.equal(entry.directory, directory);
    assert.equal(entry.relativePath, "group/standalone");
    assert.deepEqual(entry.origin, {
        kind: "standalone",
        root: f.settings.roots.tools,
        container: f.settings.roots.tools
    });

    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.entries));
    assert.ok(Object.isFrozen(entry.origin));

    const registry = await buildToolRegistrySnapshot(result);

    assert.equal(registry.entries[0].status, "definition-ready");
    assert.deepEqual(registry.entries[0].entry.origin, entry.origin);
    assert.equal(fs.existsSync(f.settings.roots.skills), false);
});

test("Skill tools are independently discoverable even when the standalone Tools root is missing", async t => {
    const f = fixture(t);
    const skill = f.skill("github", "workflows/github");
    const directory = f.associated(skill, "github-status", "operations/status");

    const result = await f.catalog();
    const entry = find(result, "github-status");

    assert.equal(result.complete, true);
    assert.equal(result.status, "ready");
    assert.equal(entry.status, "metadata-ready");
    assert.equal(entry.directory, directory);
    assert.equal(entry.relativePath, "workflows/github/tools/operations/status");
    assert.deepEqual(entry.origin, {
        kind: "skill",
        root: f.settings.roots.skills,
        container: path.join(skill, "tools"),
        skillId: "github",
        skillDirectory: skill,
        skillRelativePath: "workflows/github"
    });

    const registry = await buildToolRegistrySnapshot(result);

    assert.equal(registry.entries[0].status, "definition-ready");
    assert.deepEqual(registry.entries[0].entry.origin, entry.origin);
    assert.equal(fs.existsSync(f.settings.roots.tools), false);
});

test("Only a skill's dedicated tools container is scanned, without reading higher LOD contents", async t => {
    const f = fixture(t);
    const skill = f.skill("github");
    const visible = f.associated(skill, "visible");

    f.tool("hidden-example", "example", path.join(skill, "examples"));
    f.tool("hidden-dependency", "dependency", path.join(visible, "dependencies"));

    fs.writeFileSync(path.join(skill, "LOD0.md"), Buffer.from([255, 254]));
    fs.writeFileSync(path.join(skill, "LOD1.md"), Buffer.alloc(300 * 1024, 120));

    const result = await f.catalog();

    assert.equal(result.complete, true);
    assert.deepEqual(result.entries.map(entry => entry.manifest?.id), ["visible"]);

    const skillOnly = await buildExtensionCatalog("skills", f.settings.roots.skills);

    assert.equal(skillOnly.entries.length, 1);
    assert.equal(skillOnly.entries[0].manifest.id, "github");
    assert.equal(skillOnly.entries[0].status, "metadata-ready");
});

test("Standalone and associated tools share one collision-free executable namespace", async t => {
    const f = fixture(t);
    const first = f.skill("first");
    const second = f.skill("second");

    const standalone = f.tool("duplicate");
    const associatedOne = f.associated(first, "duplicate");
    const associatedTwo = f.associated(second, "duplicate");

    f.associated(second, "unique");

    const result = await f.catalog();
    const duplicates = result.entries.filter(entry => entry.manifest?.id === "duplicate");

    assert.equal(result.complete, true);
    assert.equal(duplicates.length, 3);

    for (const entry of duplicates) {
        assert.equal(entry.status, "conflict");

        const diagnostic = entry.diagnostics.find(item => item.code === "DUPLICATE_ID");

        assert.ok(diagnostic);
        assert.equal(diagnostic.conflictCount, 3);
        assert.equal(diagnostic.omittedLocations, 0);
        assert.deepEqual(new Set(diagnostic.locations),
            new Set([standalone, associatedOne, associatedTwo]));
    }

    assert.equal(find(result, "unique").status, "metadata-ready");

    const registry = await buildToolRegistrySnapshot(result);

    assert.deepEqual(registry.entries
        .filter(candidate => candidate.status === "definition-ready")
        .map(candidate => candidate.entry.manifest.id), ["unique"]);

    assert.deepEqual(await f.catalog(), result);
});

test("Reserved IDs and duplicates within a single source remain unavailable", async t => {
    const f = fixture(t);
    const skill = f.skill("example");

    f.tool("duplicate", "first");
    f.tool("duplicate", "second");
    f.associated(skill, "echo");

    const result = await f.catalog();
    const registry = await buildToolRegistrySnapshot(result);

    assert.equal(result.entries.filter(entry => entry.status === "conflict").length, 2);
    assert.equal(find(result, "echo").status, "reserved");
    assert.ok(find(result, "echo").diagnostics.some(item => item.code === "RESERVED_ID"));
    assert.ok(registry.entries.every(candidate => candidate.status !== "definition-ready"));
});

test("Invalid and conflicting parent skills cannot publish associated tools", async t => {
    const f = fixture(t);

    const invalid = f.skill("broken");
    f.associated(invalid, "hidden-invalid");
    fs.unlinkSync(path.join(invalid, "LOD1.md"));

    const first = f.skill("duplicate-skill", "first");
    const second = f.skill("duplicate-skill", "second");

    f.associated(first, "hidden-first");
    f.associated(second, "hidden-second");

    const valid = f.skill("valid");
    f.associated(valid, "visible");

    const result = await f.catalog();

    assert.equal(result.complete, true);
    assert.deepEqual(result.entries.map(entry => entry.manifest?.id), ["visible"]);
    assert.equal(result.diagnostics.filter(item =>
        item.code === "SKILL_TOOLS_NOT_DISCOVERED").length, 3);
});

test("An incomplete eligible tool container invalidates the combined observation rather than publishing partial identities", async t => {
    const f = fixture(t);
    f.tool("standalone");

    const skill = f.skill("broken-container");
    f.associated(skill, "nested");

    // A manifest at tools/ itself violates the container boundary.
    fs.writeFileSync(path.join(skill, "tools", "extension.json"), "{}");

    const result = await f.catalog();

    assert.equal(result.complete, false);
    assert.equal(result.status, "incomplete");
    assert.deepEqual(result.entries, []);
    assert.ok(result.diagnostics.some(item => item.code === "ROOT_IS_EXTENSION"));
    assert.ok(result.diagnostics.some(item => item.code === "INCOMPLETE_TOOL_SOURCE"));

    const registry = await buildToolRegistrySnapshot(result);

    assert.equal(registry.complete, false);
    assert.deepEqual(registry.entries, []);
});

test("Linked associated tool containers cannot expose external tool implementations", async t => {
    const f = fixture(t);
    const skill = f.skill("linked");
    const external = path.join(f.root, "external-tools");

    f.tool("outside-tool", "outside", external);

    fs.symlinkSync(external, path.join(skill, "tools"),
        process.platform === "win32" ? "junction" : "dir");

    const result = await f.catalog();

    assert.equal(result.complete, false);
    assert.deepEqual(result.entries, []);
    assert.ok(result.diagnostics.some(item => item.code === "INVALID_ROOT"));
    assert.doesNotMatch(JSON.stringify(result.entries), /outside-tool/);
});

test("Overlapping configured Tools and Skills roots are rejected before traversal", async t => {
    const f = fixture(t);

    for (const tools of [
        f.settings.roots.skills,
        path.join(f.settings.roots.skills, "nested-tools"),
        path.dirname(f.settings.roots.skills)
    ]) {
        const result = await buildCombinedToolCatalog({
            roots: { tools, skills: f.settings.roots.skills }
        });

        assert.equal(result.complete, false);
        assert.deepEqual(result.entries, []);
        assert.equal(result.statistics.scannedContainers, 0);
        assert.ok(result.diagnostics.some(item => item.code === "OVERLAPPING_EXTENSION_ROOTS"));
    }
});

test("Combined discovery shares the candidate budget across standalone tools, parent skills and associated tools", async t => {
    const f = fixture(t);

    f.tool("standalone");
    const owner = f.skill("example");
    f.associated(owner, "nested");

    const exact = await f.catalog({ limits: { maxCandidates: 3 } });

    assert.equal(exact.complete, true);
    assert.equal(exact.statistics.candidates, 3);
    assert.equal(exact.entries.length, 2);

    const exceeded = await f.catalog({ limits: { maxCandidates: 2 } });

    assert.equal(exceeded.complete, false);
    assert.deepEqual(exceeded.entries, []);
    assert.ok(exceeded.diagnostics.some(item =>
        item.code === "COMBINED_DISCOVERY_LIMIT" || item.code === "CANDIDATE_LIMIT"));

    const entryLimit = await f.catalog({ limits: { maxEntries: 1 } });

    assert.equal(entryLimit.complete, false);
    assert.deepEqual(entryLimit.entries, []);

    await assert.rejects(f.catalog({ limits: { maxCandidates: 1001 } }), /invalid combined discovery limit/i);
});

test("Discovery propagates cancellation without publishing an incomplete substitute", async t => {
    const f = fixture(t);
    f.tool("standalone");
    f.associated(f.skill("example"), "nested");

    const controller = new AbortController();
    controller.abort(new Error("Fixture discovery cancellation."));

    await assert.rejects(f.catalog({ signal: controller.signal }), /fixture discovery cancellation/i);

    let checkpoints = 0;

    await assert.rejects(f.catalog({
        checkpoint() {
            if (++checkpoints === 3) throw new Error("Fixture checkpoint cancellation.");
        }
    }), /fixture checkpoint cancellation/i);

    assert.equal((await f.catalog()).complete, true);
});

test("Fresh observations detect associated tool creation, conflicts and removal", async t => {
    const f = fixture(t);
    const skill = f.skill("example");
    f.tool("existing");

    const original = await f.catalog();

    assert.equal(original.entries.length, 1);
    assert.equal(find(original, "existing").status, "metadata-ready");

    const nested = f.associated(skill, "existing");

    const conflicted = await f.catalog();

    assert.equal(conflicted.entries.length, 2);
    assert.ok(conflicted.entries.every(entry => entry.status === "conflict"));

    fs.rmSync(nested, { recursive: true });

    const restored = await f.catalog();

    assert.equal(restored.entries.length, 1);
    assert.equal(find(restored, "existing").status, "metadata-ready");

    // Observations are detached; refreshing does not rewrite older metadata.
    assert.equal(conflicted.entries.length, 2);
    assert.ok(conflicted.entries.every(entry => entry.status === "conflict"));
    assert.equal(find(original, "existing").status, "metadata-ready");
});