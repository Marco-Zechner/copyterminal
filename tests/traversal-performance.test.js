const { runOutput } = require("./tool-test-utils");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");
const { walkDirectory } = require("../agent/tools/directory-utils");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-performance-"));
    const root = path.join(temporary, "project");
    const globalIgnoreFile = path.join(temporary, "default.gitignore");

    fs.mkdirSync(root);
    fs.writeFileSync(globalIgnoreFile, "");

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

    function write(relative, content = "needle") {
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        return file;
    }

    return { root, write, context: { cwd: root, globalIgnoreFile } };
}

// Observe actual filesystem work, not just displayed output.
// Always restore the original functions, including after a thrown error.
function observeFilesystem(root, run) {
    const events = [];
    const originals = {};

    for (const method of ["readdirSync", "readFileSync", "lstatSync"]) {
        originals[method] = fs[method];

        fs[method] = function (target, ...args) {
            if (typeof target === "string") {
                const relative = path.relative(root, path.resolve(target));

                if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
                    events.push({
                        method,
                        path: relative.split(path.sep).join("/") || "."
                    });
                }
            }

            return originals[method].call(this, target, ...args);
        };
    }

    try {
        return { output: run(), events };
    } finally {
        for (const [method, original] of Object.entries(originals)) {
            fs[method] = original;
        }
    }
}

function pathsFor(events, method) {
    return events.filter(event => event.method === method).map(event => event.path);
}

function populateLargeTree(f) {
    f.write("a/first.txt", "needle\nneedle\nneedle");
    f.write("a/second.txt", "needle");

    for (let i = 0; i < 200; i++) {
        f.write(`z/deep-${i}/file.txt`, "needle");
    }
}

test("tree stops opening directories and inspecting files at its entry limit", t => {
    const f = fixture(t);
    populateLargeTree(f);

    const { output, events } = observeFilesystem(f.root, () => runOutput(tree, {
        path: ".", depth: 20, maxEntries: 2, all: true
    }, f.context));

    assert.equal(typeof output, "string");
    assert.match(output, /DIR "a"/);
    assert.match(output, /FILE "first.txt"/);
    assert.doesNotMatch(output, /second\.txt/);
    assert.match(output, /\[ENTRY LIMIT\]/);

    assert.deepEqual(pathsFor(events, "readdirSync"), [".", "a"]);
    assert.ok(!pathsFor(events, "lstatSync").includes("a/second.txt"));
    assert.ok(!events.some(event => event.path.startsWith("z")));
});

test("search stops reading files and opening directories at its match limit", t => {
    const f = fixture(t);
    populateLargeTree(f);

    const { output, events } = observeFilesystem(f.root, () => runOutput(search, {
        path: ".", query: "needle", maxEntries: 1, depth: 20, all: true
    }, f.context));

    assert.equal(typeof output, "string");
    assert.match(output, /FILE "a\/first.txt":1/);
    assert.match(output, /Matches displayed: 1/);
    assert.match(output, /Matches found: at least 1/);
    assert.match(output, /\[ENTRY LIMIT\]/);
    assert.match(output, /\[INCOMPLETE\]/);

    assert.deepEqual(pathsFor(events, "readFileSync"), ["a/first.txt"]);
    assert.deepEqual(pathsFor(events, "readdirSync"), [".", "a"]);
});

test("search processes files incrementally and stops at its file limit", t => {
    const f = fixture(t);

    f.write("a/first.txt", "nothing here");
    f.write("b/second.txt", "needle");
    f.write("c/third.txt", "needle");

    const { output, events } = observeFilesystem(f.root, () => runOutput(search, {
        path: ".", query: "needle", maxFiles: 2, maxEntries: 50, depth: 10, all: true
    }, f.context));

    assert.match(output, /FILE "b\/second.txt":1/);
    assert.match(output, /Files considered: 2/);
    assert.match(output, /Files searched: 2/);
    assert.match(output, /Matches found: at least 1/);
    assert.match(output, /\[FILE LIMIT\]/);
    assert.match(output, /\[INCOMPLETE\]/);

    assert.deepEqual(pathsFor(events, "readFileSync"), ["a/first.txt", "b/second.txt"]);
    assert.deepEqual(pathsFor(events, "readdirSync"), [".", "a", "b"]);

    const firstRead = events.findIndex(event => event.method === "readFileSync" && event.path === "a/first.txt");
    const secondDirectory = events.findIndex(event => event.method === "readdirSync" && event.path === "b");

    // The first file is searched before the next directory is discovered.
    assert.ok(firstRead >= 0 && firstRead < secondDirectory);
});

test("depth and scan limits prevent unnecessary filesystem work", t => {
    const f = fixture(t);

    f.write("a/deep/deeper/hidden.txt", "needle");
    f.write("visible.txt", "needle");

    for (const tool of [tree, search]) {
        const { events } = observeFilesystem(f.root, () => tool.run({
            path: ".", query: "needle", depth: 1, all: true
        }, f.context));

        assert.deepEqual(pathsFor(events, "readdirSync"), ["."]);
        assert.ok(!events.some(event => event.path.startsWith("a/")));
    }

    const { output: stats, events } = observeFilesystem(f.root, () => walkDirectory(f.root, {
        maxDepth: 20, scanLimit: 1, all: true
    }, () => 1));

    assert.equal(stats.scannedEntries, 1);
    assert.equal(stats.scanLimitReached, true);
    assert.deepEqual(pathsFor(events, "readdirSync"), ["."]);
});

test("binary and oversized files consume the file budget without counting as searched", t => {
    const f = fixture(t);

    f.write("a-binary.dat", Buffer.from([0, 65, 66, 67]));
    const large = f.write("b-large.txt", "");
    fs.truncateSync(large, 5 * 1024 * 1024 + 1);
    f.write("c-visible.txt", "needle");

    const { output, events } = observeFilesystem(f.root, () => runOutput(search, {
        path: ".", query: "needle", maxFiles: 2, all: true
    }, f.context));

    assert.match(output, /Files considered: 2/);
    assert.match(output, /Files searched: 0/);
    assert.match(output, /Matches found: at least 0/);
    assert.match(output, /\[BINARY\]/);
    assert.match(output, /\[SIZE LIMIT\]/);
    assert.match(output, /\[FILE LIMIT\]/);
    assert.match(output, /\[INCOMPLETE\]/);

    // Large files must be rejected before reading their content.
    assert.deepEqual(pathsFor(events, "readFileSync"), ["a-binary.dat"]);

    const complete = runOutput(search, {
        path: ".", query: "needle", maxFiles: 10, all: true
    }, f.context);

    assert.match(complete, /Files considered: 3/);
    assert.match(complete, /Files searched: 1/);
    assert.match(complete, /FILE "c-visible.txt":1/);

    const explicit = runOutput(search, {
        path: "b-large.txt", query: "needle", all: true
    }, f.context);

    assert.match(explicit, /Files considered: 1/);
    assert.match(explicit, /Files searched: 0/);
    assert.match(explicit, /\[SIZE LIMIT\]/);
});

test("search preserves regex, case sensitivity, context lines and complete-result reporting", t => {
    const f = fixture(t);

    f.write("sample.txt", "before\nNeedle 42\nafter\nneedle 7\nend");

    const insensitive = runOutput(search, {
        path: "sample.txt",
        query: "needle [0-9]+",
        regex: true,
        caseSensitive: false,
        linesAround: 1,
        all: true
    }, f.context);

    assert.match(insensitive, /FILE "sample.txt":2/);
    assert.match(insensitive, /FILE "sample.txt":4/);
    assert.match(insensitive, /\|\s+before/);
    assert.match(insensitive, />\s+2 \| Needle 42/);
    assert.match(insensitive, /\|\s+after/);
    assert.match(insensitive, /Matches found: 2/);
    assert.doesNotMatch(insensitive, /\[INCOMPLETE\]/);

    const sensitive = runOutput(search, {
        path: "sample.txt",
        query: "needle [0-9]+",
        regex: true,
        caseSensitive: true
    }, f.context);

    assert.doesNotMatch(sensitive, /FILE "sample.txt":2/);
    assert.match(sensitive, /FILE "sample.txt":4/);
    assert.match(sensitive, /Matches found: 1/);

    const none = runOutput(search, {
        path: "sample.txt", query: "missing"
    }, f.context);

    assert.match(none, /\[NO MATCHES\]/);
    assert.match(none, /Matches found: 0/);
    assert.doesNotMatch(none, /\[INCOMPLETE\]/);

    const partial = runOutput(search, {
        path: ".", query: "needle", depth: 0, all: true
    }, f.context);

    assert.match(partial, /Matches found: at least 0/);
    assert.match(partial, /\[DEPTH LIMIT\]/);
    assert.match(partial, /\[INCOMPLETE\]/);
});

test("tree preserves regex ancestor context and respects limits", t => {
    const f = fixture(t);

    f.write("src/components/target.txt");
    f.write("src/components/unrelated.txt");
    f.write("src/other.txt");
    f.write("z/hidden.txt");

    const filtered = runOutput(tree, {
        path: ".", regex: "target\\.txt$", depth: 10, all: true
    }, f.context);

    assert.match(filtered, /DIR "src"/);
    assert.match(filtered, /DIR "components"/);
    assert.match(filtered, /FILE "target.txt"/);
    assert.doesNotMatch(filtered, /FILE "unrelated.txt"/);
    assert.doesNotMatch(filtered, /FILE "other.txt"/);
    assert.doesNotMatch(filtered, /DIR "z"/);

    const inherited = runOutput(tree, {
        path: ".", regex: "^src$", depth: 10, all: true
    }, f.context);

    assert.match(inherited, /FILE "target.txt"/);
    assert.match(inherited, /FILE "unrelated.txt"/);
    assert.match(inherited, /FILE "other.txt"/);
    assert.doesNotMatch(inherited, /DIR "z"/);

    const limited = runOutput(tree, {
        path: ".", regex: "target\\.txt$", maxEntries: 2, depth: 10, all: true
    }, f.context);

    assert.match(limited, /DIR "src"/);
    assert.match(limited, /DIR "components"/);
    assert.doesNotMatch(limited, /FILE "target.txt"/);
    assert.match(limited, /\[ENTRY LIMIT\]/);
});