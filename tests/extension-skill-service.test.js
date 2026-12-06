const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const { createExtensionConfig } = require("../extensions/config");
const { createSkillService, SKILL_LOD_LIMITS, MAX_SKILL_PAGE_SIZE } = require("../extensions/skill-service");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-skills-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const skills = config.load().roots.skills;
    const service = createSkillService({ config });

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    function bundle(id, description = `Description of ${id}.`, relativePath = id) {
        const directory = path.join(skills, relativePath);
        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));

        fs.writeFileSync(path.join(directory, "LOD2.md"), description);
        fs.writeFileSync(path.join(directory, "LOD1.md"), "Intermediate instructions.\n");
        fs.writeFileSync(path.join(directory, "LOD0.md"), "Complete instructions.\n");

        return directory;
    }

    return { root, config, skills, service, bundle };
}

test("Missing Skills storage produces an empty complete catalog without creating directories", async t => {
    const f = fixture(t);

    const result = await f.service.list();

    assert.equal(result.status, "missing");
    assert.equal(result.complete, true);
    assert.equal(result.total, 0);
    assert.equal(result.nextOffset, null);
    assert.deepEqual(result.entries, []);
    assert.equal(fs.existsSync(f.skills), false);
});

test("Skill listings load only requested LOD2 descriptions and preserve organizational paths", async t => {
    const f = fixture(t);
    const first = f.bundle("alpha", "Git repository workflow.", "group/alpha");
    const second = f.bundle("beta", "Build workflow.", "group/beta");

    // Invalid contents at these detail levels must not affect LOD2 listing.
    fs.writeFileSync(path.join(first, "LOD0.md"), Buffer.from([255, 254]));
    fs.writeFileSync(path.join(second, "LOD1.md"), Buffer.alloc(SKILL_LOD_LIMITS[1] + 1, 120));

    const page = await f.service.list({ limit: 1 });

    assert.equal(page.total, 2);
    assert.equal(page.nextOffset, 1);
    assert.equal(page.entries.length, 1);
    assert.equal(page.entries[0].id, "alpha");
    assert.equal(page.entries[0].relativePath, "group/alpha");
    assert.equal(page.entries[0].description, "Git repository workflow.");
    assert.equal(page.entries[0].status, "metadata-ready");
    assert.equal(Object.hasOwn(page.entries[0], "content"), false);

    const next = await f.service.list({ offset: page.nextOffset, limit: 1 });

    assert.equal(next.entries[0].id, "beta");
    assert.equal(next.entries[0].description, "Build workflow.");
    assert.equal(next.nextOffset, null);
    assert.ok(Object.isFrozen(next));
    assert.ok(Object.isFrozen(next.entries));
});

test("Search uses literal case-insensitive terms across IDs and LOD2 descriptions", async t => {
    const f = fixture(t);
    const a = f.bundle("git-alpha", "Repository review.");
    f.bundle("git-beta", "Repository testing.");
    f.bundle("build", "Compile project.");

    fs.writeFileSync(path.join(a, "LOD0.md"), "PRIVATE_FULL_SKILL_KEYWORD");

    const first = await f.service.search({ query: "GIT repository", limit: 1 });

    assert.equal(first.total, 2);
    assert.equal(first.entries[0].id, "git-alpha");
    assert.equal(first.nextOffset, 1);

    const second = await f.service.search({
        query: "git repository", offset: first.nextOffset, limit: 1
    });

    assert.equal(second.entries[0].id, "git-beta");
    assert.equal(second.nextOffset, null);

    assert.equal((await f.service.search({ query: "PRIVATE_FULL_SKILL_KEYWORD" })).total, 0);
    assert.equal((await f.service.search({ query: ".*" })).total, 0);
});

test("Explicit retrieval preserves exact Unicode text, line endings and observed content hash", async t => {
    const f = fixture(t);
    const directory = f.bundle("example");
    const content = "\uFEFF# Grüße 世界\r\n\nInstructions\r";
    const bytes = Buffer.from(content);

    fs.writeFileSync(path.join(directory, "LOD0.md"), bytes);

    const result = await f.service.get({ id: "example", lod: 0 });

    assert.equal(result.content, content);
    assert.equal(result.directory, directory);
    assert.equal(result.filename, "LOD0.md");
    assert.equal(result.bytes, bytes.length);
    assert.equal(result.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.ok(Object.isFrozen(result));

    assert.equal((await f.service.get({ id: "example", lod: 1 })).content,
        "Intermediate instructions.\n");

    assert.equal((await f.service.get({ id: "example", lod: 2 })).content,
        "Description of example.");

    fs.writeFileSync(path.join(directory, "LOD0.md"), "Updated instructions.");

    const updated = await f.service.get({ id: "example", lod: 0 });

    assert.equal(updated.content, "Updated instructions.");
    assert.notEqual(updated.sha256, result.sha256);
});

test("Oversized, malformed and empty documents are rejected without silent truncation", async t => {
    const f = fixture(t);
    const directory = f.bundle("example");
    const full = path.join(directory, "LOD0.md");

    for (const content of [
        Buffer.alloc(SKILL_LOD_LIMITS[0] + 1, 120),
        Buffer.from([255, 254]),
        " \n ",
        "invalid\0text"
    ]) {
        fs.writeFileSync(full, content);

        await assert.rejects(f.service.get({ id: "example", lod: 0 }));
    }

    fs.writeFileSync(path.join(directory, "LOD2.md"), Buffer.alloc(SKILL_LOD_LIMITS[2] + 1, 120));

    const listed = await f.service.list();

    assert.equal(listed.entries[0].status, "description-unavailable");
    assert.equal(Object.hasOwn(listed.entries[0], "description"), false);

    const searched = await f.service.search({ query: "example" });

    assert.equal(searched.total, 0);
    assert.equal(searched.unavailable, 1);
});

test("Duplicate identities and malformed manifests cannot publish retrievable skills", async t => {
    const f = fixture(t);

    f.bundle("duplicate", "First copy.", "first");
    f.bundle("duplicate", "Second copy.", "second");

    const broken = f.bundle("broken");
    fs.writeFileSync(path.join(broken, "extension.json"), "{ malformed");

    const result = await f.service.list();

    assert.equal(result.total, 3);
    assert.equal(result.entries.filter(row => row.status === "conflict").length, 2);
    assert.equal(result.entries.filter(row => row.status === "invalid").length, 1);
    assert.ok(result.entries.every(row => !Object.hasOwn(row, "description")));

    await assert.rejects(f.service.get({ id: "duplicate", lod: 0 }), /no unique metadata-ready/i);
    await assert.rejects(f.service.get({ id: "broken", lod: 0 }), /no unique metadata-ready/i);

    assert.equal((await f.service.search({ query: "copy" })).unavailable, 3);
});

test("Incomplete catalogs never expose partially discovered skills", async t => {
    const f = fixture(t);

    f.bundle("example");

    fs.writeFileSync(path.join(f.skills, "extension.json"), "{}");

    const result = await f.service.list();

    assert.equal(result.complete, false);
    assert.equal(result.total, 0);
    assert.deepEqual(result.entries, []);
    assert.ok(result.diagnostics.some(item => item.code === "ROOT_IS_EXTENSION"));

    await assert.rejects(f.service.get({ id: "example", lod: 0 }), /incomplete catalog/i);
});

test("Skills reject linked documentation and do not load external source", async t => {
    const f = fixture(t);
    const directory = f.bundle("example");
    const outside = path.join(f.root, "outside.txt");

    fs.writeFileSync(outside, "EXTERNAL_PRIVATE_CONTENT");
    fs.unlinkSync(path.join(directory, "LOD0.md"));

    try {
        fs.symlinkSync(outside, path.join(directory, "LOD0.md"), "file");
    } catch (error) {
        if (process.platform === "win32" && ["EPERM", "EACCES"].includes(error.code)) {
            t.skip("Windows file symlink permission unavailable.");
            return;
        }
        throw error;
    }

    const result = await f.service.list();

    assert.equal(result.entries[0].status, "invalid");
    assert.doesNotMatch(JSON.stringify(result), /EXTERNAL_PRIVATE_CONTENT/);

    await assert.rejects(f.service.get({ id: "example", lod: 0 }));
});

test("Skills reject arbitrary request fields, paths, levels and pagination", async t => {
    const f = fixture(t);

    for (const request of [
        { id: "../outside", lod: 0 },
        { id: "example", lod: "0" },
        { id: "example", lod: 3 },
        { id: "example" },
        { id: "example", lod: 0, path: f.root }
    ]) {
        await assert.rejects(f.service.get(request));
    }

    for (const request of [
        { offset: -1 }, { limit: 0 },
        { limit: MAX_SKILL_PAGE_SIZE + 1 },
        { limit: 1.5 }, { path: f.root }
    ]) {
        await assert.rejects(f.service.list(request));
    }

    for (const query of ["", " ", "x".repeat(257), "bad\0query", null]) {
        await assert.rejects(f.service.search({ query }));
    }

    assert.equal(fs.existsSync(f.skills), false);
});

test("Cancellation and configured location changes prevent publication", async t => {
    const f = fixture(t);
    f.bundle("example");

    const controller = new AbortController();
    controller.abort(new Error("Fixture cancellation."));

    await assert.rejects(f.service.list({}, { signal: controller.signal }), /fixture cancellation/i);
    await assert.rejects(f.service.search({ query: "example" }, { signal: controller.signal }), /fixture cancellation/i);
    await assert.rejects(f.service.get({ id: "example", lod: 0 }, { signal: controller.signal }), /fixture cancellation/i);

    const alternative = path.join(f.root, "other-skills");
    fs.mkdirSync(alternative);

    let checkpoints = 0;

    await assert.rejects(f.service.list({}, {
        checkpoint() {
            if (++checkpoints === 2) f.config.save({ skills: alternative });
        }
    }), /skills location changed/i);

    const result = await f.service.list();

    assert.equal(result.total, 0);
    assert.equal(result.complete, true);
    assert.equal(result.root, alternative);
});