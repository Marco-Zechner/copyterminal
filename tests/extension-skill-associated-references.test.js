const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const { createExtensionConfig } = require("../extensions/config");
const { createSkillService } = require("../extensions/skill-service");
const { createExtensionManagementTool } = require("../extensions/management");
const attachments = require("../ui/skill-attachments");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-skill-references-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const { roots } = config.load();
    const marker = path.join(root, "implementation-executed.txt");

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    function skill(id, description = `Workflow for ${id}.`, relativePath = id) {
        const directory = path.join(roots.skills, relativePath);
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));
        fs.writeFileSync(path.join(directory, "LOD2.md"), description);
        fs.writeFileSync(path.join(directory, "LOD1.md"), "INTERMEDIATE_SKILL_CONTENT");
        fs.writeFileSync(path.join(directory, "LOD0.md"), "FULL_SKILL_CONTENT\r\nGrüße 世界\r");
        return directory;
    }

    function tool(container, id, relativePath = id) {
        const directory = path.join(container, relativePath);
        fs.mkdirSync(directory, { recursive: true });

        // These are catalog candidates, not validated executable
        // definitions. Skill discovery must not inspect their code.
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: {}
        }));
        fs.writeFileSync(path.join(directory, "help.md"), "PRIVATE_TOOL_HELP_CONTENT");
        fs.writeFileSync(path.join(directory, "index.cjs"), [
            'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "executed");',
            'throw new Error("TOOL_IMPLEMENTATION_MUST_NOT_EXECUTE");'
        ].join("\n"));

        return directory;
    }

    return {
        root, config, roots, marker, skill, tool,
        service: createSkillService({ config }),
        management: createExtensionManagementTool({ config })
    };
}

function reference(id, status = "metadata-ready") {
    return { id, status };
}

function complete(entries, total = entries.length) {
    return { complete: true, total, omitted: total - entries.length, entries };
}

function decode(result) {
    assert.equal(result.ok, true, result.error);
    return JSON.parse(result.output.slice(result.structuralPrefixChars));
}

test("Skills list, search and retrieval expose only their own descriptive associated-tool references", async t => {
    const f = fixture(t);
    const github = f.skill("github", "Git repository workflow.", "group/github");
    const build = f.skill("build", "Compile software.");

    f.tool(path.join(github, "tools"), "repo-info");
    f.tool(path.join(github, "tools"), "release-info");
    f.tool(path.join(build, "tools"), "build-info");
    f.tool(f.roots.tools, "standalone-info");

    const listed = await f.service.list();
    const githubRow = listed.entries.find(row => row.id === "github");
    const buildRow = listed.entries.find(row => row.id === "build");

    const expected = complete([reference("release-info"), reference("repo-info")]);

    assert.deepEqual(githubRow.associatedTools, expected);
    assert.deepEqual(buildRow.associatedTools, complete([reference("build-info")]));

    const searched = await f.service.search({ query: "GIT repository" });
    assert.equal(searched.total, 1);
    assert.deepEqual(searched.entries[0].associatedTools, expected);

    const retrieved = await f.service.get({ id: "github", lod: 0 });
    assert.deepEqual(retrieved.associatedTools, expected);
    assert.equal(retrieved.content, "FULL_SKILL_CONTENT\r\nGrüße 世界\r");
    assert.equal(retrieved.bytes, Buffer.byteLength(retrieved.content));
    assert.equal(retrieved.sha256, createHash("sha256").update(retrieved.content).digest("hex"));

    assert.ok(Object.isFrozen(retrieved.associatedTools));
    assert.ok(Object.isFrozen(retrieved.associatedTools.entries));
    assert.ok(retrieved.associatedTools.entries.every(Object.isFrozen));

    assert.doesNotMatch(JSON.stringify(listed), /FULL_SKILL_CONTENT|INTERMEDIATE_SKILL_CONTENT|PRIVATE_TOOL_HELP_CONTENT/);
    assert.doesNotMatch(JSON.stringify(githubRow.associatedTools), /standalone-info|build-info/);
    assert.equal(fs.existsSync(f.marker), false);

    const output = decode(await f.management.run({ action: "get-skill", id: "github", lod: 0 }));

    assert.deepEqual(output.associatedTools, expected);
    assert.match(output.note, /discovery only/i);
    assert.match(output.note, /not execution approval/i);
    assert.equal(Object.hasOwn(output.associatedTools, "approval"), false);
    assert.equal(fs.existsSync(f.marker), false);
});

test("Associated-tool references report global conflicts and refresh without executing implementations", async t => {
    const f = fixture(t);
    const directory = f.skill("github");

    f.tool(path.join(directory, "tools"), "repo-info");
    const standalone = f.tool(f.roots.tools, "repo-info");

    const conflicted = await f.service.get({ id: "github", lod: 2 });
    assert.deepEqual(conflicted.associatedTools, complete([reference("repo-info", "conflict")]));

    fs.rmSync(standalone, { recursive: true });

    const current = await f.service.get({ id: "github", lod: 2 });
    assert.deepEqual(current.associatedTools, complete([reference("repo-info")]));

    assert.deepEqual(conflicted.associatedTools, complete([reference("repo-info", "conflict")]));
    assert.equal(conflicted.sha256, current.sha256);
    assert.equal(fs.existsSync(f.marker), false);
});

test("Incomplete combined tool discovery does not publish partial references or block valid skill text", async t => {
    const f = fixture(t);
    const directory = f.skill("github");
    f.tool(path.join(directory, "tools"), "repo-info");

    fs.mkdirSync(f.roots.tools, { recursive: true });
    fs.writeFileSync(path.join(f.roots.tools, "extension.json"), "{}");

    const expected = { complete: false, total: null, omitted: null, entries: [] };

    const listed = await f.service.list();
    assert.equal(listed.complete, true);
    assert.deepEqual(listed.entries[0].associatedTools, expected);

    const retrieved = await f.service.get({ id: "github", lod: 0 });
    assert.equal(retrieved.content, "FULL_SKILL_CONTENT\r\nGrüße 世界\r");
    assert.deepEqual(retrieved.associatedTools, expected);

    const result = decode(await f.management.run({ action: "get-skill", id: "github", lod: 0 }));
    assert.deepEqual(result.associatedTools, expected);
    assert.equal(fs.existsSync(f.marker), false);
});

test("Associated-tool references are bounded with explicit omitted counts and valid empty observations", async t => {
    const f = fixture(t);
    const directory = f.skill("many-tools");
    f.skill("no-tools");

    for (let i = 0; i < 19; i++) {
        const id = `tool-${String(i).padStart(2, "0")}`;
        f.tool(path.join(directory, "tools"), id);
    }

    const retrieved = await f.service.get({ id: "many-tools", lod: 1 });

    assert.equal(retrieved.associatedTools.complete, true);
    assert.equal(retrieved.associatedTools.total, 19);
    assert.equal(retrieved.associatedTools.entries.length, 16);
    assert.equal(retrieved.associatedTools.omitted, 3);

    assert.deepEqual(retrieved.associatedTools.entries.map(entry => entry.id),
        Array.from({ length: 16 }, (_, i) => `tool-${String(i).padStart(2, "0")}`));

    const empty = await f.service.get({ id: "no-tools", lod: 2 });
    assert.deepEqual(empty.associatedTools, complete([]));

    assert.equal(fs.existsSync(f.marker), false);
});

test("Manual skill attachments retain immutable descriptive references and discard executable authority", async t => {
    const f = fixture(t);
    const directory = f.skill("github");
    f.tool(path.join(directory, "tools"), "repo-info");

    const retrieved = await f.service.get({ id: "github", lod: 0 });
    const supplied = JSON.parse(JSON.stringify(retrieved));

    supplied.associatedTools.approval = { enabled: true };
    supplied.associatedTools.entries[0].service = { run: "invented" };
    supplied.associatedTools.entries[0].fingerprint = "invented";

    const historical = attachments.add([], supplied);

    assert.deepEqual(historical[0], retrieved);
    assert.ok(Object.isFrozen(historical[0].associatedTools));
    assert.ok(Object.isFrozen(historical[0].associatedTools.entries));
    assert.ok(Object.isFrozen(historical[0].associatedTools.entries[0]));

    supplied.associatedTools.entries[0].id = "changed";
    assert.equal(historical[0].associatedTools.entries[0].id, "repo-info");

    f.tool(f.roots.tools, "repo-info");

    const updated = await f.service.get({ id: "github", lod: 0 });
    const replacement = attachments.add(historical, updated);

    assert.equal(historical[0].associatedTools.entries[0].status, "metadata-ready");
    assert.equal(replacement[0].associatedTools.entries[0].status, "conflict");
    assert.equal(historical[0].sha256, replacement[0].sha256);

    const transcript = "Original execution output.\r\n";
    const copied = attachments.composeCopy(transcript, historical);
    assert.ok(copied.startsWith(transcript + attachments.BEGIN));

    const decoded = JSON.parse(copied.slice(transcript.length + attachments.BEGIN.length, -attachments.END.length));
    assert.deepEqual(decoded.attachments, historical);
    assert.match(decoded.note, /historical discovery observations/i);

    for (const invalid of [
        { ...retrieved.associatedTools, omitted: 5 },
        { ...retrieved.associatedTools, complete: false },
        complete([reference("../outside")]),
        complete(Array.from({ length: 17 }, (_, i) => reference(`tool-${i}`)))
    ]) {
        assert.throws(() => attachments.add(historical, { ...retrieved, associatedTools: invalid }));
    }

    const legacy = { ...retrieved };
    delete legacy.associatedTools;

    assert.equal(Object.hasOwn(attachments.add([], legacy)[0], "associatedTools"), false);
    assert.equal(fs.existsSync(f.marker), false);
});