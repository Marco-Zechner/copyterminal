const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const agent = require("../agent");
const { diagnoseAgent } = require("../agent/diagnostics");
const { createExtensionConfig } = require("../extensions/config");
const { createExtensionManagementTool } = require("../extensions/management");
const { normalizeArguments } = require("../extensions/management-arguments");
const { applyChanges } = require("../ui/agent-source");

function batch(...lines) {
    return ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n");
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-skill-agent-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const skills = config.load().roots.skills;
    const cwd = path.join(root, "project");

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    fs.mkdirSync(cwd);

    function bundle(id, description) {
        const directory = path.join(skills, id);
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));
        fs.writeFileSync(path.join(directory, "LOD2.md"), description);
        fs.writeFileSync(path.join(directory, "LOD1.md"), "INTERMEDIATE_SKILL_CONTENT");
        fs.writeFileSync(path.join(directory, "LOD0.md"), "FULL_SKILL_CONTENT\r\nGrüße 世界\r");
        fs.writeFileSync(path.join(directory, "index.cjs"), 'throw new Error("SKILL_MUST_NOT_EXECUTE");');
        return directory;
    }

    return { root, config, skills, cwd, bundle, management: createExtensionManagementTool({ config }) };
}

function execute(f, ...lines) {
    return new Promise((resolve, reject) => {
        let output = "";
        const started = agent.run({
            input: batch(...lines), cwd: f.cwd, extensionConfig: f.config,
            onOutput(value, metadata) {
                if (!metadata?.event && metadata?.stream !== "diagnostic") output += String(value ?? "");
            },
            onExit(exit) { resolve({ exit, output }); }
        });
        if (!started.ok) reject(new Error(started.error));
    });
}

test("Skills actions normalize numeric invocation arguments without mutating original values", () => {
    const raw = { action: "search-skills", query: "Git workflow", offset: "1", limit: "20" };

    assert.deepEqual(normalizeArguments(raw), {
        action: "search-skills", query: "Git workflow", offset: 1, limit: 20
    });
    assert.equal(raw.offset, "1");
    assert.deepEqual(normalizeArguments({ action: "get-skill", id: "github", lod: "0" }), {
        action: "get-skill", id: "github", lod: 0
    });
    assert.deepEqual(normalizeArguments({ action: "list-skills" }), { action: "list-skills" });
});

test("Skills actions reject missing, unrelated and out-of-range arguments", () => {
    for (const args of [
        { action: "get-skill", id: "example" },
        { action: "get-skill", id: "example", lod: 3 },
        { action: "get-skill", id: "../outside", lod: 0 },
        { action: "get-skill", id: "example", lod: 0, path: "." },
        { action: "list-skills", query: "unexpected" },
        { action: "list-skills", offset: -1 },
        { action: "list-skills", limit: 51 },
        { action: "list-skills", limit: null },
        { action: "list-skills", limit: "1e1" },
        { action: "list-skills", limit: " 1" },
        { action: "search-skills" },
        { action: "search-skills", query: " \t " },
        { action: "search-skills", query: "a\nb" },
        { action: "search-skills", query: "x".repeat(257) },
        { action: "search-skills", query: "git", lod: 0 }
    ]) {
        assert.throws(() => normalizeArguments(args), undefined, JSON.stringify(args));
    }
});

test("Skills invocations parse through the existing Agent tool and preserve original source", () => {
    for (const line of [
        "~~:extensions action=list-skills",
        "~~:extensions action=list-skills offset=20 limit=10",
        '~~:extensions action=search-skills query="Git workflow"',
        "~~:extensions action=get-skill id=github lod=0"
    ]) {
        const source = batch(line);
        const parsed = agent.parse(source);
        assert.equal(parsed.ok, true, parsed.error);
        assert.equal(parsed.cleanedInput, source);
        assert.equal(diagnoseAgent(source).diagnostics.length, 0);

        const original = parsed.modules.find(module => module.type === "extensions");
        const parts = { prefix: "", raw: source, suffix: "" };
        const unchanged = applyChanges(parts, [{ original, updated: { ...original, args: { ...original.args } } }]);

        assert.equal(unchanged.raw, source);
    }
});

test("Invalid skill invocations receive ordinary Agent parser diagnostics", () => {
    for (const line of [
        "~~:extensions action=get-skill id=example",
        "~~:extensions action=get-skill id=example lod=4",
        "~~:extensions action=list-skills limit=51",
        "~~:extensions action=search-skills",
        "~~:extensions action=get-skill id=example lod=0 activate=true"
    ]) {
        const parsed = agent.parse(batch(line));
        assert.equal(parsed.ok, false, line);
        assert.equal(parsed.code, "AGENT_EXTENSION_ARGUMENT");
        assert.equal(diagnoseAgent(batch(line)).diagnostics[0].code, "AGENT_EXTENSION_ARGUMENT");
    }
});

function decodeManagementOutput(result, action) {
    assert.equal(result.ok, true, result.error);
    assert.equal(typeof result.output, "string");

    // Decode using the structural offsets supplied by tool-result.js.
    const prefix = result.structuralPrefixChars;
    const suffix = result.structuralSuffixChars ?? 0;

    assert.ok(Number.isSafeInteger(prefix) && prefix > 0);
    assert.equal(suffix, 0, "Management unexpectedly returned a structural suffix.");
    assert.ok(prefix < result.output.length);

    const header = result.output.slice(0, prefix).trimEnd();

    assert.match(header, /~~:extensions(?:\s|$)/, `Unexpected management header: ${header}`);

    const content = JSON.parse(result.output.slice(prefix));

    assert.equal(content.action, action);

    return content;
}

test("Management lists and searches compact descriptions without returning higher detail levels", async t => {
    const f = fixture(t);
    f.bundle("github", "Git repository workflow.");
    f.bundle("build", "Compile software.");

    const listed = await f.management.run({ action: "list-skills", limit: 1 });
    assert.equal(listed.ok, true, listed.error);

    const list = decodeManagementOutput(listed, "list-skills");
    assert.equal(list.total, 2);
    assert.equal(list.nextOffset, 1);
    assert.equal(list.entries.length, 1);
    assert.doesNotMatch(listed.output, /FULL_SKILL_CONTENT|INTERMEDIATE_SKILL_CONTENT/);

    const found = await f.management.run({ action: "search-skills", query: "GIT repository" });
    assert.equal(found.ok, true, found.error);

    const search = decodeManagementOutput(found, "search-skills");
    assert.equal(search.total, 1);
    assert.equal(search.entries[0].id, "github");
    assert.equal(search.entries[0].description, "Git repository workflow.");
    assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("Explicit Skills retrieval preserves exact decoded text and never executes associated files", async t => {
    const f = fixture(t);
    const directory = f.bundle("example", "Example skill.");
    const source = "FULL_SKILL_CONTENT\r\nGrüße 世界\r";

    const first = await f.management.run({ action: "get-skill", id: "example", lod: "0" });
    assert.equal(first.ok, true, first.error);

    const result = decodeManagementOutput(first, "get-skill");
    assert.equal(result.content, source);
    assert.equal(result.bytes, Buffer.byteLength(source));
    assert.match(result.sha256, /^[0-9a-f]{64}$/);

    fs.writeFileSync(path.join(directory, "LOD0.md"), "Reloaded document.");

    const second = await f.management.run({ action: "get-skill", id: "example", lod: 0 });
    assert.equal(second.ok, true);

    const reloaded = decodeManagementOutput(second, "get-skill");

    assert.equal(reloaded.content, "Reloaded document.");
    assert.notEqual(reloaded.sha256, result.sha256);
    assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("The actual Agent processor executes the new Skills operations", { timeout: 15000 }, async t => {
    const f = fixture(t);
    f.bundle("example", "Searchable workflow.");

    const result = await execute(f,
        "~~:extensions action=list-skills limit=1",
        '~~:extensions action=search-skills query="searchable workflow"',
        "~~:extensions action=get-skill id=example lod=0",
        "~~:echo SKILL_AGENT_COMPLETE"
    );

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /Searchable workflow/);
    assert.match(result.output, /FULL_SKILL_CONTENT/);
    assert.match(result.output, /SKILL_AGENT_COMPLETE/);
    assert.doesNotMatch(result.output, /INTERMEDIATE_SKILL_CONTENT|SKILL_MUST_NOT_EXECUTE/);
    assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("Incomplete skill catalogs return explicit management failure rather than partial context", async t => {
    const f = fixture(t);
    f.bundle("example", "Example skill.");
    fs.writeFileSync(path.join(f.skills, "extension.json"), "{}");

    for (const request of [
        { action: "list-skills" },
        { action: "search-skills", query: "example" },
        { action: "get-skill", id: "example", lod: 0 }
    ]) {
        const result = await f.management.run(request);
        assert.equal(result.ok, false);
        assert.match(result.error, /incomplete/i);
        assert.doesNotMatch(result.output ?? "", /FULL_SKILL_CONTENT/);
    }
});