const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");

const { createExtensionConfig } = require("../extensions/config");
const { createSkillService } = require("../extensions/skill-service");

const SOURCE = path.resolve(__dirname, "../bundled-extensions/skills");
const IDS = ["extension-authoring", "tool-creation"];

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-default-skills-"));
    const directory = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const config = createExtensionConfig(directory);
    const root = config.load().roots.skills;

    fs.mkdirSync(root, { recursive: true });

    for (const id of IDS) {
        fs.cpSync(path.join(SOURCE, id), path.join(root, id), {
            recursive: true, force: false, errorOnExist: true
        });
    }

    return { root, service: createSkillService({ config }) };
}

test("Shipped default Skills contain only their declarative guidance files", () => {
    for (const id of IDS) {
        const directory = path.join(SOURCE, id);
        const names = fs.readdirSync(directory).sort();

        assert.deepEqual(names, ["LOD0.md", "LOD1.md", "LOD2.md", "extension.json"].sort());

        const manifest = JSON.parse(fs.readFileSync(path.join(directory, "extension.json"), "utf8"));

        assert.deepEqual(manifest, {
            version: 1, kind: "skills", id, definition: {}
        });

        const limits = { 0: 256 * 1024, 1: 16 * 1024, 2: 2 * 1024 };

        for (const lod of [0, 1, 2]) {
            const file = path.join(directory, `LOD${lod}.md`);
            const bytes = fs.readFileSync(file);

            assert.ok(fs.lstatSync(file).isFile());
            assert.ok(bytes.length > 0 && bytes.length <= limits[lod]);
            assert.ok(!bytes.includes(0));
        }

        const lengths = [2, 1, 0].map(lod =>
            fs.statSync(path.join(directory, `LOD${lod}.md`)).size);

        assert.ok(lengths[0] < lengths[1] && lengths[1] < lengths[2],
            `${id} must provide progressively more detailed guidance.`);
    }
});

test("Actual Skill discovery recognizes both shipped defaults without associated executable tools", async t => {
    const f = fixture(t);
    const result = await f.service.list({ offset: 0, limit: 20 });

    assert.equal(result.complete, true);
    assert.equal(result.total, IDS.length);
    assert.deepEqual(result.entries.map(entry => entry.id).sort(), IDS);

    for (const entry of result.entries) {
        assert.equal(entry.status, "metadata-ready");
        assert.ok(entry.description.length > 0);
        assert.equal(entry.associatedTools.complete, true);
        assert.equal(entry.associatedTools.total, 0);
        assert.deepEqual(entry.associatedTools.entries, []);
    }
});

test("Default Skill search discovers tool and extension authoring workflows", async t => {
    const f = fixture(t);

    const tools = await f.service.search({ query: "create dynamic tool", offset: 0, limit: 20 });
    const extensions = await f.service.search({ query: "author skills reminders", offset: 0, limit: 20 });

    assert.equal(tools.complete, true);
    assert.equal(extensions.complete, true);

    assert.deepEqual(tools.entries.map(entry => entry.id), ["tool-creation"]);
    assert.deepEqual(extensions.entries.map(entry => entry.id), ["extension-authoring"]);
});

test("All shipped default LOD documents round-trip through the production Skill service", async t => {
    const f = fixture(t);

    for (const id of IDS) {
        for (const lod of [0, 1, 2]) {
            const bytes = fs.readFileSync(path.join(SOURCE, id, `LOD${lod}.md`));
            const result = await f.service.get({ id, lod });

            assert.equal(result.id, id);
            assert.equal(result.content, bytes.toString("utf8"));
            assert.equal(result.bytes, bytes.length);
            assert.equal(result.sha256, createHash("sha256").update(bytes).digest("hex"));
        }
    }
});

test("Installed default Skill copies can be edited without modifying shipped resources", async t => {
    const f = fixture(t);
    const original = fs.readFileSync(path.join(SOURCE, "tool-creation", "LOD1.md"), "utf8");
    const updated = original + "\n\nUser customization.\n";

    fs.writeFileSync(path.join(f.root, "tool-creation", "LOD1.md"), updated, "utf8");

    const result = await f.service.get({ id: "tool-creation", lod: 1 });

    assert.equal(result.content, updated);
    assert.equal(fs.readFileSync(path.join(SOURCE, "tool-creation", "LOD1.md"), "utf8"), original);
});