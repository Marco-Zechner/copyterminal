const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const { createExtensionConfig } = require("../extensions/config");
const { createSkillService } = require("../extensions/skill-service");
const { createExtensionManagementTool } = require("../extensions/management");

const EXAMPLE = path.resolve(__dirname, "../examples/skills/github-repository-workflow");
const SKILL = "github-repository-workflow";
const TOOL = "github-repository-info";

const implementation = require(path.join(EXAMPLE, "tools", TOOL, "index.cjs"));

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-example-github-"));
    const root = fs.realpathSync.native(temporary);
    const cwd = path.join(root, "project");
    const globalConfig = path.join(root, "empty-git-config");
    const template = path.join(root, "empty-template");

    fs.mkdirSync(cwd);
    fs.mkdirSync(template);
    fs.writeFileSync(globalConfig, "");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const config = createExtensionConfig(path.join(root, "data"));

    function git(...args) {
        const result = spawnSync("git", args, {
            cwd, encoding: "utf8", windowsHide: true,
            timeout: 15000, maxBuffer: 64 * 1024,
            env: {
                ...process.env,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: globalConfig,
                GIT_TERMINAL_PROMPT: "0"
            }
        });

        assert.ifError(result.error);
        assert.equal(result.status, 0, `Git fixture command failed: ${args[0]}`);

        return result.stdout.trim();
    }

    function initialize() {
        git("init", "--quiet", `--template=${template}`);
        git("symbolic-ref", "HEAD", "refs/heads/example");
    }

    function commit() {
        git("-c", "user.name=CopyTerminal Example", "-c", "user.email=example@example.invalid",
            "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${template}`,
            "commit", "--quiet", "--allow-empty", "-m", "Example checkpoint");

        return git("rev-parse", "HEAD");
    }

    return { root, cwd, config, git, initialize, commit };
}

function inspect(cwd) {
    const result = implementation({ cwd });
    assert.equal(result.ok, true, result.error);
    return JSON.parse(result.output);
}

test("The distributed GitHub skill and associated tool satisfy current extension discovery contracts", async t => {
    const f = fixture(t);
    const skills = f.config.load().roots.skills;

    fs.mkdirSync(skills, { recursive: true });
    fs.cpSync(EXAMPLE, path.join(skills, SKILL), { recursive: true, errorOnExist: true, force: false });

    const service = createSkillService({ config: f.config });
    const management = createExtensionManagementTool({ config: f.config });

    const listed = await service.search({ query: "github repository" });

    assert.equal(listed.total, 1);
    assert.equal(listed.entries[0].id, SKILL);

    const references = {
        complete: true, total: 1, omitted: 0,
        entries: [{ id: TOOL, status: "metadata-ready" }]
    };

    assert.deepEqual(listed.entries[0].associatedTools, references);

    for (const lod of [2, 1, 0]) {
        const document = await service.get({ id: SKILL, lod });
        assert.equal(document.lod, lod);
        assert.ok(document.content.includes(TOOL));
        assert.deepEqual(document.associatedTools, references);
    }

    const validation = await management.run({ action: "validate-tool", id: TOOL });
    assert.equal(validation.ok, true, validation.error);

    const candidate = JSON.parse(validation.output.slice(validation.structuralPrefixChars));

    assert.equal(candidate.status, "definition-ready");
    assert.equal(candidate.origin.kind, "skill");
    assert.equal(candidate.origin.skillId, SKILL);
    assert.equal(candidate.authorizationGranted, false);
    assert.deepEqual(candidate.definition.arguments, []);
    assert.equal(candidate.definition.payload, "none");

    assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("The example reads local branch and commit information without returning remote credentials", t => {
    const f = fixture(t);
    f.initialize();
    const commit = f.commit();

    const remotes = [
        "https://github.com/example/project.git",
        "https://fixture-user:fixture-secret@github.com/example/project.git",
        "git@github.com:example/project.git",
        "ssh://git@github.com/example/project.git"
    ];

    for (const remote of remotes) {
        f.git("config", "--local", "remote.origin.url", remote);

        const before = f.git("status", "--porcelain");
        const result = implementation({ cwd: f.cwd });

        assert.equal(result.ok, true, result.error);
        assert.doesNotMatch(result.output, /fixture-user|fixture-secret|https:|ssh:|git@/);

        assert.deepEqual(JSON.parse(result.output), {
            branch: "example", detached: false, commit,
            origin: { kind: "github", repository: "example/project" }
        });

        assert.equal(f.git("status", "--porcelain"), before);
        assert.equal(f.git("config", "--local", "--get", "remote.origin.url"), remote);
        assert.equal(f.git("rev-parse", "HEAD"), commit);
    }
});

test("The example distinguishes unborn branches and detached HEAD without inventing repository information", t => {
    const f = fixture(t);
    f.initialize();

    assert.deepEqual(inspect(f.cwd), {
        branch: "example", detached: false, commit: null,
        origin: { kind: "missing", repository: null }
    });

    const commit = f.commit();
    f.git("-c", `core.hooksPath=${path.join(f.root, "empty-template")}`, "checkout", "--quiet", "--detach");

    assert.deepEqual(inspect(f.cwd), {
        branch: null, detached: true, commit,
        origin: { kind: "missing", repository: null }
    });
});

test("The example rejects non-repositories and does not misidentify unrelated remote hosts", t => {
    const f = fixture(t);

    const outside = implementation({ cwd: f.cwd });

    assert.equal(outside.ok, false);
    assert.match(outside.error, /Git working tree/i);

    f.initialize();

    for (const remote of [
        "https://private.example.invalid/hidden/project.git",
        "https://github.com.example.invalid/example/project.git",
        "https://github.com/example/project/extra",
        "https://github.com/example/project.git?private-token=secret"
    ]) {
        f.git("config", "--local", "remote.origin.url", remote);

        const result = implementation({ cwd: f.cwd });

        assert.equal(result.ok, true, result.error);
        assert.deepEqual(JSON.parse(result.output).origin, { kind: "other", repository: null });
        assert.doesNotMatch(result.output, /private\.example|private-token|hidden\/project/);
    }

    assert.equal(implementation({ cwd: "." }).ok, false);
});