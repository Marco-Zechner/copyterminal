const { runOutput } = require("./tool-test-utils");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createGlobalIgnoreConfig } = require("../agent/tools/global-ignore-config");
const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-global-ignore-"));
    const file = path.join(directory, "default.gitignore");

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    return { directory, file, config: createGlobalIgnoreConfig(file) };
}

test("global ignore configuration is created and persists across service instances", t => {
    const { file, config } = fixture(t);

    assert.equal(fs.existsSync(file), false);

    const initial = config.load();

    assert.equal(initial.text, "");
    assert.equal(fs.existsSync(file), true);

    const text = "# My rules\nnode_modules/\n*.log\n!keep.log\n";
    const saved = config.save(text, initial.revision);

    assert.equal(saved.text, text);
    assert.notEqual(saved.revision, initial.revision);
    assert.equal(fs.readFileSync(file, "utf8"), text);

    // Simulate creating a new application-side configuration service.
    const restarted = createGlobalIgnoreConfig(file);

    assert.deepEqual(restarted.load(), saved);

    // Empty rules are valid and must also persist.
    restarted.save("", saved.revision);

    assert.equal(config.load().text, "");
});

test("stale global ignore revisions cannot overwrite external changes", t => {
    const { directory, file, config } = fixture(t);

    const initial = config.load();

    fs.writeFileSync(file, "external-change/\n");

    assert.throws(() => config.save("stale-change/\n", initial.revision), /changed externally/);
    assert.equal(fs.readFileSync(file, "utf8"), "external-change/\n");

    const current = config.load();

    config.save("updated/\n", current.revision);

    assert.equal(config.load().text, "updated/\n");
    assert.deepEqual(fs.readdirSync(directory), ["default.gitignore"]);
});

test("invalid configuration inputs fail without modifying existing rules", t => {
    const { file, config } = fixture(t);

    const initial = config.load();
    const saved = config.save("existing/\n", initial.revision);

    assert.throws(() => config.save(null, saved.revision), /must be text/);
    assert.throws(() => config.save("replacement/", null), /Missing.*revision/);
    assert.equal(fs.readFileSync(file, "utf8"), "existing/\n");

    fs.unlinkSync(file);
    fs.mkdirSync(file);

    assert.throws(() => config.load(), /regular file/);
    assert.ok(fs.statSync(file).isDirectory());
});

test("saved global rules immediately affect tree and search across project roots", t => {
    const { directory, file, config } = fixture(t);

    const roots = ["project-a", "project-b"].map(name => path.join(directory, name));

    for (const root of roots) {
        fs.mkdirSync(root);
        fs.writeFileSync(path.join(root, "visible.txt"), "needle");
        fs.writeFileSync(path.join(root, "hidden.log"), "needle");
        fs.writeFileSync(path.join(root, "keep.log"), "needle");
        fs.writeFileSync(path.join(root, ".gitignore"), "!keep.log\n");
    }

    function outputs(root, all = false) {
        const context = { cwd: root, globalIgnoreFile: file };

        return [
            runOutput(tree, { path: ".", all }, context),
            runOutput(search, { path: ".", query: "needle", all }, context)
        ];
    }

    const initial = config.load();

    for (const root of roots) {
        for (const output of outputs(root)) {
            assert.match(output, /hidden\.log/);
        }
    }

    const saved = config.save("*.log\n", initial.revision);

    for (const root of roots) {
        for (const output of outputs(root)) {
            assert.match(output, /visible\.txt/);
            assert.match(output, /keep\.log/);
            assert.doesNotMatch(output, /hidden\.log/);
        }

        for (const output of outputs(root, true)) {
            assert.match(output, /hidden\.log/);
        }
    }

    config.save("", saved.revision);

    for (const root of roots) {
        for (const output of outputs(root)) {
            assert.match(output, /hidden\.log/);
        }
    }
});