const { runOutput } = require("./tool-test-utils");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { walkDirectory, lstatTraversalRoot } = require("../agent/tools/directory-utils");
const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-traversal-"));
    const root = path.join(directory, "project");
    const globalIgnoreFile = path.join(directory, "default.gitignore");

    fs.mkdirSync(root);
    fs.writeFileSync(globalIgnoreFile, "");

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    function write(relative, content = "needle") {
        const file = path.join(root, relative);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, "utf8");
    }

    function walk(options = {}, start = root) {
        const items = [];
        const stats = walkDirectory(start, {
            projectRoot: root,
            globalIgnoreFile,
            maxDepth: 20,
            ...options
        }, item => {
            items.push(item);
            return 1;
        });

        return {
            items,
            stats,
            paths: items.map(item => item.relativePath)
        };
    }

    return {
        directory, root, globalIgnoreFile, write, walk,
        context: { cwd: root, globalIgnoreFile }
    };
}

test("default filtering does not hardcode build or hidden directories", t => {
    const f = fixture(t);

    for (const directory of ["node_modules", "bin", "obj", "dist", "build", ".hidden"]) {
        f.write(`${directory}/visible.txt`);
    }

    f.write(".git/config");
    f.write(".gitignore", "*.tmp\n");
    f.write("ignored.tmp");
    f.write(".hidden-file");

    const { paths } = f.walk();

    for (const directory of ["node_modules", "bin", "obj", "dist", "build", ".hidden"]) {
        assert.ok(paths.includes(`${directory}/visible.txt`), directory);
    }

    assert.ok(paths.includes(".hidden-file"));
    assert.ok(paths.includes(".gitignore"));
    assert.ok(!paths.includes(".git"));
    assert.ok(!paths.includes("ignored.tmp"));
});

test("Git-compatible nested rules, negations and excluded parents", t => {
    const f = fixture(t);

    f.write(".gitignore", [
        "*.log",
        "!keep.log",
        "/root-only.txt",
        "excluded/",
        "!excluded/keep.txt",
        "**/cache/*.tmp",
        "\\#literal",
        "\\!literal",
        "directory-only/"
    ].join("\n"));

    for (const file of [
        "drop.log", "keep.log", "root-only.txt",
        "excluded/keep.txt",
        "src/root-only.txt",
        "src/drop.log", "src/keep.log",
        "src/cache/drop.tmp", "src/cache/keep.txt",
        "#literal", "!literal",
        "directory-only",
        "src/directory-only/drop.txt"
    ]) f.write(file);

    f.write("src/.gitignore", "!keep.log\n");

    const { paths } = f.walk();

    for (const visible of [
        "keep.log",
        "src/root-only.txt",
        "src/keep.log",
        "src/cache/keep.txt",
        "directory-only"
    ]) assert.ok(paths.includes(visible), visible);

    for (const hidden of [
        "drop.log",
        "root-only.txt",
        "excluded",
        "excluded/keep.txt",
        "src/drop.log",
        "src/cache/drop.tmp",
        "#literal",
        "!literal",
        "src/directory-only"
    ]) assert.ok(!paths.includes(hidden), hidden);
});

test("project rules can re-include directories excluded globally", t => {
    const f = fixture(t);

    fs.writeFileSync(f.globalIgnoreFile, [
        "/generated/",
        "/generated/*.tmp",
        "/src/private/"
    ].join("\n"));

    f.write(".gitignore", "!generated/\n");
    f.write("generated/visible.txt");
    f.write("generated/drop.tmp");
    f.write("src/.gitignore", "!private/\n");
    f.write("src/private/visible.txt");

    const { paths } = f.walk();

    assert.ok(paths.includes("generated"));
    assert.ok(paths.includes("generated/visible.txt"));
    assert.ok(!paths.includes("generated/drop.tmp"));
    assert.ok(paths.includes("src/private"));
    assert.ok(paths.includes("src/private/visible.txt"));
});

test("nested project rules override earlier project rules", t => {
    const f = fixture(t);

    f.write(".gitignore", "/src/private/\n/src/private/*.tmp\n");
    f.write("src/.gitignore", "!private/\n");
    f.write("src/private/visible.txt");
    f.write("src/private/drop.tmp");

    const { paths } = f.walk();

    assert.ok(paths.includes("src/private/visible.txt"));
    assert.ok(!paths.includes("src/private/drop.tmp"));
});

test("a selected subdirectory retains ancestor project ignore rules", t => {
    const f = fixture(t);

    f.write(".gitignore", "generated/\n*.tmp\n");
    f.write("src/generated/drop.txt");
    f.write("src/visible.txt");
    f.write("src/drop.tmp");
    f.write("src/keep.tmp");
    f.write("src/.gitignore", "!keep.tmp\n");

    const { paths } = f.walk({}, path.join(f.root, "src"));

    assert.ok(paths.includes("visible.txt"));
    assert.ok(paths.includes("keep.tmp"));
    assert.ok(!paths.includes("drop.tmp"));
    assert.ok(!paths.includes("generated"));
});

test("explicitly selected ignored roots remain accessible", t => {
    const f = fixture(t);

    f.write(".gitignore", "/ignored/\n/ignored/*.tmp\n");
    f.write("ignored/visible.txt");
    f.write("ignored/drop.tmp");
    f.write("ignored/global-hidden.txt");

    fs.writeFileSync(f.globalIgnoreFile, "/global-hidden.txt\n");

    const { paths } = f.walk({}, path.join(f.root, "ignored"));

    assert.ok(paths.includes("visible.txt"));
    assert.ok(!paths.includes("drop.tmp"));
    assert.ok(!paths.includes("global-hidden.txt"));
});

test("all=true bypasses ignore filtering but preserves all limits", t => {
    const f = fixture(t);

    fs.writeFileSync(f.globalIgnoreFile, "global-hidden/\n");

    f.write(".gitignore", "project-hidden/\n.gitignore\n");
    f.write(".git/config");
    f.write("project-hidden/visible.txt");
    f.write("global-hidden/visible.txt");
    f.write("deep/one/two/three.txt");

    const normal = f.walk();
    const all = f.walk({ all: true });

    assert.ok(!normal.paths.includes(".git"));
    assert.ok(!normal.paths.includes("project-hidden"));
    assert.ok(!normal.paths.includes("global-hidden"));

    for (const visible of [
        ".git/config",
        ".gitignore",
        "project-hidden/visible.txt",
        "global-hidden/visible.txt"
    ]) assert.ok(all.paths.includes(visible), visible);

    const depth = f.walk({ all: true, maxDepth: 1 });
    assert.ok(depth.items.every(item => item.depth === 1));
    assert.ok(depth.stats.depthLimitedDirectories > 0);

    const entries = f.walk({ all: true, maxEntries: 2 });
    assert.equal(entries.items.length, 2);
    assert.equal(entries.stats.entryLimitReached, true);

    const files = f.walk({ all: true, maxFiles: 1 });
    assert.equal(files.stats.filesVisited, 1);
    assert.equal(files.stats.fileLimitReached, true);

    const scan = f.walk({ all: true, scanLimit: 2 });
    assert.equal(scan.stats.scannedEntries, 2);
    assert.equal(scan.stats.scanLimitReached, true);

    const empty = f.walk({ all: true, maxDepth: 0 });
    assert.equal(empty.items.length, 0);
    assert.equal(empty.stats.scannedEntries, 0);
    assert.equal(empty.stats.depthLimitReachedAtRoot, true);
});

test("excluded and depth-limited directories are not opened", t => {
    const f = fixture(t);

    f.write(".gitignore", "ignored/\n");
    f.write("ignored/deep/hidden.txt");
    f.write("allowed/deep/hidden.txt");
    f.write("allowed/visible.txt");

    const opened = [];
    const original = fs.readdirSync;

    fs.readdirSync = function (directory, ...args) {
        opened.push(path.resolve(directory));
        return original.call(this, directory, ...args);
    };

    let result;

    try {
        result = f.walk({ maxDepth: 2 });
    } finally {
        fs.readdirSync = original;
    }

    assert.ok(opened.includes(f.root));
    assert.ok(opened.includes(path.join(f.root, "allowed")));
    assert.ok(!opened.includes(path.join(f.root, "ignored")));
    assert.ok(!opened.includes(path.join(f.root, "allowed", "deep")));
    assert.ok(result.paths.includes("allowed/visible.txt"));
});

test("walker rejects visitors that exceed the remaining output budget", t => {
    const f = fixture(t);
    f.write("visible.txt");

    assert.throws(() => walkDirectory(f.root, {
        all: true,
        maxEntries: 1
    }, () => 2), /remaining entry budget/);
});

test("tree and search both honor ancestor and global ignore rules", t => {
    const f = fixture(t);

    f.write(".gitignore", "*.tmp\n");
    f.write("src/visible.txt");
    f.write("src/ignored.tmp");
    f.write("src/global-hidden.txt");
    fs.writeFileSync(f.globalIgnoreFile, "/global-hidden.txt\n");

    const treeOutput = runOutput(tree, { path: "src", depth: 5 }, f.context);
    const searchOutput = runOutput(search, { path: "src", query: "needle", depth: 5 }, f.context);

    assert.equal(typeof treeOutput, "string");
    assert.equal(typeof searchOutput, "string");

    for (const output of [treeOutput, searchOutput]) {
        assert.match(output, /visible\.txt/);
        assert.doesNotMatch(output, /ignored\.tmp/);
        assert.doesNotMatch(output, /global-hidden\.txt/);
    }

    const treeAll = runOutput(tree, { path: "src", all: true }, f.context);
    const searchAll = runOutput(search, { path: "src", query: "needle", all: true }, f.context);

    for (const output of [treeAll, searchAll]) {
        assert.match(output, /visible\.txt/);
        assert.match(output, /ignored\.tmp/);
        assert.match(output, /global-hidden\.txt/);
    }
});

test("symbolic links and Windows junctions are not traversed", t => {
    const f = fixture(t);

    const external = path.join(f.directory, "external");
    const link = path.join(f.root, "linked");

    fs.mkdirSync(path.join(external, "sub"), { recursive: true });
    fs.writeFileSync(path.join(external, "sub", "secret.txt"), "needle");

    fs.symlinkSync(external, link, process.platform === "win32" ? "junction" : "dir");

    const { items, paths } = f.walk({ all: true });

    assert.equal(items.find(item => item.relativePath === "linked").type, "link");
    assert.ok(!paths.some(item => item.startsWith("linked/")));

    assert.throws(() => lstatTraversalRoot(path.join(link, "sub")), /Symbolic link/);

    assert.match(runOutput(tree, { path: "linked" }, f.context), /not followed/);
    assert.match(runOutput(search, { path: "linked", query: "needle" }, f.context), /not followed/);

    const treeResult = tree.run({ path: "linked/sub" }, f.context);
    const searchResult = search.run({ path: "linked/sub", query: "needle" }, f.context);

    assert.equal(treeResult.ok, false);
    assert.equal(searchResult.ok, false);
    assert.match(treeResult.error, /Symbolic link/);
    assert.match(searchResult.error, /Symbolic link/);
});

test("directory traversal order is repeatable", t => {
    const f = fixture(t);

    for (const file of ["file10.txt", "file2.txt", "file1.txt", "z/one.txt", "a/two.txt"]) {
        f.write(file);
    }

    const first = f.walk().paths;
    const second = f.walk().paths;

    assert.deepEqual(first, second);
    assert.ok(first.indexOf("file2.txt") < first.indexOf("file10.txt"));
    assert.deepEqual(first.slice(0, 4), ["a", "a/two.txt", "z", "z/one.txt"]);
});